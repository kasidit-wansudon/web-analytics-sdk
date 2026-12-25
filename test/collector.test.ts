import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, beforeEach, test } from 'node:test'
import { createCollector } from '../collector/collector.ts'

const SHOP = 'https://shop.example'
let collector: ReturnType<typeof createCollector> | undefined
let address = ''

beforeEach(async () => {
  collector?.close()
  collector = createCollector({ file: ':memory:', apps: { shop: [SHOP], blog: ['https://blog.example'] } })
  await new Promise<void>((ready) => collector!.server.listen(0, '127.0.0.1', ready))
  address = `http://127.0.0.1:${(collector.server.address() as AddressInfo).port}/collect`
})
after(() => collector?.close())

const event = (more: object = {}) => ({
  event: 'page_view',
  url: `${SHOP}/teas`,
  timestamp: new Date().toISOString(),
  properties: {},
  ...more,
})
const batch = (more: object = {}) => ({
  app_id: 'shop',
  batch_id: 'b1',
  session_id: 's1',
  sent_at: new Date().toISOString(),
  dropped: 0,
  events: [event()],
  ...more,
})
const post = (body: unknown, origin = SHOP) =>
  fetch(address, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'text/plain' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

test('a repeated batch counts once, also when both copies arrive together', async () => {
  const answers = await Promise.all([post(batch()), post(batch()), post(batch())])
  assert.deepEqual(answers.map(({ status }) => status), [204, 204, 204])
  assert.equal(collector!.events('shop').length, 1)
})

test('views and visits per page', async () => {
  await post(batch({ batch_id: '1', events: [event(), event(), event({ url: `${SHOP}/` })] }))
  await post(batch({ batch_id: '2', session_id: 's2' }))
  const today = new Date().toISOString().slice(0, 10)
  assert.deepEqual(collector!.pages('shop').map((row) => ({ ...row })), [
    { day: today, url: `${SHOP}/teas`, views: 3, visits: 2 },
    { day: today, url: `${SHOP}/`, views: 1, visits: 1 },
  ])
})

test('a wrong clock in the browser is corrected', async () => {
  const wrong = Date.now() - 400 * 86_400_000
  await post(
    batch({
      sent_at: new Date(wrong).toISOString(),
      events: [event({ timestamp: new Date(wrong - 60_000).toISOString() })],
    }),
  )
  const stored = Date.parse(collector!.events('shop')[0]!.occurred_at as string)
  assert.ok(Math.abs(Date.now() - 60_000 - stored) < 5000)
})

test('what the SDK would have cleaned is cleaned here too', async () => {
  await post(
    batch({
      events: [event({ url: `${SHOP}/u/ann@example.com?token=1`, properties: { note: 'ann@example.com', deep: { a: 1 } } })],
    }),
  )
  const [row] = collector!.events('shop')
  assert.equal(row!.url, `${SHOP}/u/[email]`)
  assert.equal(row!.properties, '{"note":"[email]"}')
})

test('bad requests are refused with a status the SDK does not repeat', async () => {
  const cases: [unknown, number, string?][] = [
    ['{', 400],
    ['null', 400],
    [batch({ events: [null] }), 400],
    [batch({ events: [event({ timestamp: 'yesterday' })] }), 400],
    [batch({ events: [event({ url: 'javascript:alert(1)' })] }), 400],
    [batch({ events: Array.from({ length: 101 }, () => event()) }), 400],
    [batch({ app_id: 'blog' }), 403],
    [batch({ app_id: '__proto__' }), 403],
    [batch(), 403, 'https://evil.example'],
    ['x'.repeat(900_000), 413],
  ]
  for (const [body, status, origin] of cases) {
    assert.equal((await post(body, origin)).status, status, JSON.stringify(body)?.slice(0, 80))
  }
  assert.equal(collector!.events('shop').length, 0)
})

test('a body without end is cut off', async () => {
  const endless = new ReadableStream({ pull: (controller) => controller.enqueue(new Uint8Array(65_536)) })
  const init = { method: 'POST', headers: { Origin: SHOP }, body: endless, duplex: 'half' }
  const answer = await fetch(address, init as RequestInit).catch(() => 'cut off')
  assert.ok(answer === 'cut off' || (answer as Response).status === 413)
})

test('a database that fails is a reason to try again, not to give up', async (t) => {
  t.mock.method(console, 'error', () => {})
  const failing = batch({ events: [event(), event()] })
  collector!.db.exec("CREATE TRIGGER broken BEFORE INSERT ON events WHEN (SELECT count(*) FROM events) = 1 BEGIN SELECT RAISE(ABORT, 'disk'); END")
  const answer = await post(failing)
  assert.equal(answer.status, 503)
  assert.equal(answer.headers.get('Retry-After'), '30')
  collector!.db.exec('DROP TRIGGER broken')
  assert.equal((await post(failing)).status, 204) // the batch id was not kept from the failed attempt
  assert.equal(collector!.events('shop').length, 2)
})

test('only the sites on the list may read the answer', async () => {
  assert.equal((await post(batch())).headers.get('Access-Control-Allow-Origin'), SHOP)
  assert.equal((await post(batch(), 'https://evil.example')).headers.get('Access-Control-Allow-Origin'), null)
})
