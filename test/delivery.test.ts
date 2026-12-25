import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openPage, wait } from './page.ts'

const quiet = { autoTrack: { pageViews: false } }

test('events go out together, when enough of them wait or the interval is over', async () => {
  const page = openPage()
  page.start({ ...quiet, batchSize: 3, batchInterval: 5000 })
  page.analytics.track('a')
  page.analytics.track('b')
  await wait(4999)
  assert.equal(page.sent.length, 0)
  await wait(1)
  assert.deepEqual(page.names(), ['a', 'b'])
  for (const name of ['c', 'd', 'e', 'f']) page.analytics.track(name)
  await wait(0)
  assert.deepEqual(page.sent.map(({ payload }) => payload.events.length), [2, 3, 1])
})

test('a failed batch is repeated with the same id and before newer events', async () => {
  const page = openPage()
  page.answers.push('offline', 503)
  page.start({ ...quiet, batchInterval: 1000 })
  page.analytics.track('first')
  await wait(1000)
  page.analytics.track('second')
  await wait(2000)
  await wait(4000)
  const ids = page.sent.map(({ payload }) => payload.batch_id)
  assert.equal(new Set(ids.slice(0, 3)).size, 1)
  assert.notEqual(ids[3], ids[0])
  assert.deepEqual(page.names(), ['first', 'first', 'first', 'second'])
  assert.equal(page.sent[2]!.payload.events[0]!.timestamp, '2026-04-11T10:00:00.000Z')
  assert.notEqual(page.sent[2]!.payload.sent_at, page.sent[0]!.payload.sent_at)
})

test('a busy page does not hammer a server that is down', async () => {
  const page = openPage()
  page.answers.push(...Array<number>(1000).fill(500))
  page.start({ ...quiet, batchSize: 1, batchInterval: 1000 })
  for (let second = 0; second < 3600; second++) {
    page.analytics.track('tick')
    await wait(1000)
  }
  // 2, 4, 8 ... 300 seconds, shortened by up to half
  assert.ok(page.sent.length >= 15 && page.sent.length <= 32, `${page.sent.length} requests in an hour`)

  const before = page.sent.length
  page.answers.length = 0
  await wait(300_000)
  // One event in the repeated batch and the last 1000 of those that waited.
  assert.equal(page.sent.slice(before).flatMap(({ payload }) => payload.events).length, 1001)
})

test('after a failure and a success full batches go out at once again', async () => {
  const page = openPage()
  page.answers.push(503)
  page.start({ ...quiet, batchSize: 2 })
  page.analytics.track('a')
  await page.analytics.flush()
  await page.analytics.flush()
  page.analytics.track('b')
  page.analytics.track('c')
  await wait(0)
  assert.deepEqual(page.names(), ['a', 'a', 'b', 'c'])
})

test('Retry-After is respected', async () => {
  const page = openPage()
  page.answers.push({ status: 429, retryAfter: '120' })
  page.start({ ...quiet, batchInterval: 1000 })
  page.analytics.track('a')
  await wait(1000)
  await wait(119_999)
  assert.equal(page.sent.length, 1)
  await wait(1)
  assert.equal(page.sent.length, 2)
})

test('Retry-After also counts when the timer for new events is already running', async () => {
  const page = openPage()
  page.answers.push({ status: 429, retryAfter: '120' })
  page.start({ ...quiet, batchSize: 1, batchInterval: 1000 })
  page.analytics.track('a')
  await wait(0)
  await wait(119_999)
  assert.equal(page.sent.length, 1)
  await wait(1)
  assert.equal(page.sent.length, 2)
})

test('Retry-After may be a date, and a huge one does not overflow the timer', async () => {
  const page = openPage()
  page.answers.push({ status: 503, retryAfter: 'Sat, 11 Apr 2026 10:10:01 GMT' }, { status: 503, retryAfter: '99999999' })
  page.start({ ...quiet, batchInterval: 1000 })
  page.analytics.track('a')
  await wait(1000)
  await wait(599_999)
  assert.equal(page.sent.length, 1)
  await wait(1)
  assert.equal(page.sent.length, 2)
  await wait(24 * 3_600_000 - 1) // real browsers fire at once when a timer is longer than 2^31 ms
  assert.equal(page.sent.length, 2)
  await wait(1)
  assert.equal(page.sent.length, 3)
})

test('a batch the server refuses is given up, reported and does not block the next one', async () => {
  const page = openPage()
  page.answers.push(400)
  page.start({ ...quiet, batchSize: 2 })
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) page.analytics.track(name)
  await wait(0)
  assert.deepEqual(page.names(), ['a', 'b', 'c', 'd', 'e', 'f'])
  assert.deepEqual(page.sent.map(({ payload }) => payload.dropped), [0, 2, 0])
})

test('memory is limited: the oldest events are dropped and counted', async () => {
  const page = openPage()
  page.answers.push('offline')
  page.start({ ...quiet, batchSize: 100 })
  page.analytics.track('first')
  await wait(5000)
  for (let i = 0; i < 1200; i++) page.analytics.track(`e${i}`)
  await wait(10_000)
  assert.equal(page.events().length, 1 + 1 + 1000)
  assert.equal(page.events()[2]!.event, 'e200')
  assert.equal(page.sent[2]!.payload.dropped, 200)
})

test('switching tabs during an outage does not pile up batches without end', async () => {
  const page = openPage()
  page.answers.push(...Array<'offline'>(5000).fill('offline'))
  page.start(quiet)
  for (let i = 0; i < 50; i++) {
    page.analytics.track(`e${i}`)
    page.show('hidden')
    await wait(0)
    page.show('visible')
  }
  page.answers.length = 0
  page.sent.length = 0
  page.analytics.track('back')
  await page.analytics.flush()
  assert.equal(page.sent.length, 21)
  const dropped = page.sent.reduce((sum, { payload }) => sum + payload.dropped, 0)
  assert.equal(page.events().length + dropped, 51)
})

test('a server that never answers does not stop the queue', async () => {
  const page = openPage()
  page.answers.push('silence')
  page.start(quiet)
  page.analytics.track('a')
  await wait(5000)
  await wait(20_000)
  await wait(10_000)
  assert.equal(page.sent.length, 2)
  assert.equal(page.sent[1]!.payload.batch_id, page.sent[0]!.payload.batch_id)
})

test('only one request at a time, however often flush() is called', async () => {
  const page = openPage()
  page.answers.push('silence')
  page.start(quiet)
  page.analytics.track('a')
  void page.analytics.flush()
  page.analytics.track('b')
  void page.analytics.flush()
  await wait(0)
  assert.deepEqual(page.names(), ['a'])
})

test('a page that is left sends at once, in requests the browser accepts', async () => {
  const page = openPage()
  page.start({ ...quiet, batchSize: 100 })
  const props = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'ก'.repeat(200)]))
  for (let i = 0; i < 9; i++) page.analytics.track(`big${i}`, props)
  page.show('hidden')
  assert.ok(page.sent.length > 0) // before any promise had a chance to run
  const bytes = page.sent.reduce((sum, { init }) => sum + Buffer.byteLength(init.body as string), 0)
  assert.ok(bytes <= 64 * 1024, `${bytes} bytes`)
  assert.ok(page.sent.every(({ init }) => init.keepalive))
  // What did not fit is not lost if the visitor comes back.
  page.show('visible')
  await wait(5000)
  assert.deepEqual(page.names(), Array.from({ length: 9 }, (_, i) => `big${i}`))
})

test('bytes that are already on the way count when the page is left', async () => {
  const page = openPage()
  page.start({ ...quiet, batchSize: 2 })
  page.answers.push('silence')
  const props = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'ก'.repeat(200)]))
  for (let i = 0; i < 6; i++) page.analytics.track(`big${i}`, props)
  page.show('hidden')
  const bytes = page.sent.reduce((sum, { init }) => sum + Buffer.byteLength(init.body as string), 0)
  assert.ok(page.sent.length >= 1 && bytes <= 64 * 1024, `${bytes} bytes`)
})

test('a visit ends after 30 quiet minutes, and a batch does not mix two visits', async () => {
  const page = openPage()
  page.start({ ...quiet, batchInterval: 4 * 3_600_000 })
  page.analytics.track('a')
  await wait(29 * 60_000)
  page.analytics.track('b')
  await wait(29 * 60_000)
  page.analytics.track('c') // 58 minutes after a, but never 30 without an event
  await wait(31 * 60_000)
  page.analytics.track('d')
  await page.analytics.flush()
  const [first, second] = page.sent.map(({ payload }) => payload)
  assert.deepEqual(first!.events.map(({ event }) => event), ['a', 'b', 'c'])
  assert.deepEqual(second!.events.map(({ event }) => event), ['d'])
  assert.notEqual(first!.session_id, second!.session_id)
})

test('nothing thrown inside reaches the page, but a missing endpoint does', async (t) => {
  const page = openPage()
  assert.throws(() => page.start({ endpoint: '' }), TypeError)
  page.start(quiet)
  const warn = t.mock.method(console, 'warn', () => {})
  const trap = {
    get price() {
      throw new Error('boom')
    },
  }
  page.analytics.track('a', trap)
  page.analytics.trackPageView('http://[broken')
  page.analytics.track('') // the endpoint would refuse the whole batch because of it
  assert.equal(warn.mock.callCount(), 3)
  page.analytics.track('b')
  await wait(5000)
  assert.deepEqual(page.names(), ['b'])
})

test('flush() right after init() takes the event that was tracked in between', async () => {
  const page = openPage()
  page.start(quiet)
  page.analytics.track('a')
  await page.analytics.flush()
  assert.deepEqual(page.names(), ['a'])
})
