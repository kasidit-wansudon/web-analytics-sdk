import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanProps, cleanUrl, scrubText } from '../src/scrub.ts'
import { openPage, wait } from './page.ts'

const HERE = 'https://shop.example/'

test('personal data in text is replaced', () => {
  for (const [text, clean] of [
    ['Mail from ann.b+news@mail.example.com!', 'Mail from [email]'],
    ['อีเมล สมชาย@ตัวอย่าง.ไทย ค่ะ', 'อีเมล [email] ค่ะ'],
    ['paid with 4111 1111 1111 1111', 'paid with [number]'],
    ['id 1-2345-67890-12-3', 'id [number]'],
    ['call +66 81 234 5678', 'call [number]'],
    ['call +1 (555) 123-4567.', 'call [number].'],
    ['call +1.555.123.4567', 'call [number]'],
    ["o'brien@example.com wrote", '[email] wrote'],
    ['card_4111111111111111', 'card_[number]'],
  ] as const) {
    assert.equal(scrubText(text), clean)
  }
})

test('ordinary numbers and dates stay', () => {
  for (const text of [
    'ORD-20260411-001',
    '2026-12-25 10:30',
    '1,299.00 THB',
    '550e8400-e29b-41d4-a716-446655440000',
    '1 + 2 @ 3',
  ]) {
    assert.equal(scrubText(text), text)
  }
})

test('an address that crosses the length limit does not leak its first half', () => {
  const text = scrubText('x'.repeat(190) + ' ann@example.com')
  assert.equal(text.length, 198)
  assert.ok(!text.includes('ann'))
})

test('a URL keeps the path and the parameters on the list, nothing else', () => {
  const href = 'https://ann:secret@shop.example/u/ann%40example.com/orders?token=abc&utm_source=news&q=shoes#access_token=1'
  assert.equal(cleanUrl(href, HERE), 'https://shop.example/u/[email]/orders')
  assert.equal(cleanUrl(href, HERE, { keepParams: ['utm_source', 'utm_medium'] }), 'https://shop.example/u/[email]/orders?utm_source=news')
  assert.equal(cleanUrl('/a?ref=ann@example.com', HERE, { keepParams: ['ref'] }), 'https://shop.example/a?ref=%5Bemail%5D')
  assert.equal(cleanUrl('/u/ann%2540example.com', HERE), 'https://shop.example/u/[email]')
  assert.equal(cleanUrl('/call/+66 81 234 5678', HERE), 'https://shop.example/call/[number]')
  assert.equal(cleanUrl('/pay/4111 1111 1111 1111', HERE), 'https://shop.example/pay/[number]')
})

test('a long list of addresses leaves no half address at the end', () => {
  const text = scrubText(Array(100).fill('firstname.lastname.with.a.long.tail@department.example.com').join(' '))
  assert.equal(text.replaceAll('[email]', '').trim(), '')
})

test('a hostile address cannot freeze the page of the visitor who opens it, or the collector', () => {
  const started = performance.now()
  for (const part of ['%40', '%2540', 'a', '@', 'a@', 'a@.', 'a%40.', '.', '1 ', '%201', '+1', '+1(']) {
    const text = part.repeat(20_000 / part.length)
    scrubText(text, 1000)
    scrubText(`${text}!`, 1000)
  }
  const took = performance.now() - started
  assert.ok(took < 3000, `${took} ms`)
})

test('cleanPath decides about the path, and hides it when it fails', () => {
  const cleanPath = (path: string) => path.replace(/\d+/g, ':id')
  assert.equal(cleanUrl('/orders/4711', HERE, { cleanPath }), 'https://shop.example/orders/:id')
  const broken = () => {
    throw new Error('oops')
  }
  assert.equal(cleanUrl('/patients/somchai', HERE, { cleanPath: broken }), 'https://shop.example/[hidden]')
})

test('properties are flat, limited and cleaned, keys as well', () => {
  assert.deepEqual(
    cleanProps({
      plan: 'pro',
      amount: 99.99,
      float: 99.99 * 3,
      trial: false,
      card: 4111111111111111,
      user: { name: 'Ann' },
      list: ['ann@example.com'],
      nothing: null,
      nan: NaN,
      when: new Date(),
      'ann@example.com': 1,
    }),
    { plan: 'pro', amount: 99.99, float: 299.96999999999997, trial: false, card: '[number]', '[email]': 1 },
  )
  const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, 'v'.repeat(1000)]))
  assert.equal(Object.keys(cleanProps(many)).length, 30)
  assert.equal(cleanProps(many).k0, 'v'.repeat(200))
})

test('nothing on the way out can carry the visitor: no cookies, no referrer, no raw address', async () => {
  const page = openPage({
    url: 'https://shop.example/reset?token=s3cret&email=ann@example.com',
    referrer: 'https://search.example/results?q=my+illness',
  })
  page.start()
  await wait(5000)
  const { init, payload } = page.sent[0]!
  assert.equal(init.credentials, 'omit')
  assert.equal(init.referrerPolicy, 'no-referrer')
  assert.equal(payload.events[0]!.url, 'https://shop.example/reset')
  assert.equal(payload.events[0]!.properties.referrer, 'https://search.example')
  assert.doesNotMatch(init.body as string, /s3cret|ann|illness/)
  assert.equal(page.win.document.cookie, '')
  assert.equal(page.win.localStorage.length, 0)
  assert.deepEqual(Object.keys(page.win.sessionStorage), ['_wa_visit'])
})

test('session: false sends no id and stores nothing', async () => {
  const page = openPage()
  page.start({ session: false })
  await wait(5000)
  assert.ok(!('session_id' in page.sent[0]!.payload))
  assert.equal(page.win.sessionStorage.length, 0)
})

for (const [name, value] of [
  ['globalPrivacyControl', true],
  ['doNotTrack', '1'],
] as const) {
  test(`${name} keeps the SDK silent until the visitor agrees`, async () => {
    const page = openPage()
    Object.defineProperty(page.win.navigator, name, { value })
    page.start()
    page.analytics.track('ignored')
    await wait(5000)
    assert.equal(page.sent.length, 0)
    assert.equal(page.win.sessionStorage.length, 0)

    page.analytics.enable()
    await wait(5000)
    assert.deepEqual(page.names(), ['page_view'])
  })
}

test('respectSignals: false counts them all the same', async () => {
  const page = openPage()
  Object.defineProperty(page.win.navigator, 'doNotTrack', { value: '1' })
  page.start({ respectSignals: false })
  await wait(5000)
  assert.deepEqual(page.names(), ['page_view'])
})

test('disable() throws away what waits, forgets the visit and lasts', async () => {
  const page = openPage()
  page.start()
  page.analytics.track('before')
  page.analytics.disable()
  page.analytics.track('after')
  page.show('hidden')
  await page.analytics.flush()
  await wait(60_000)
  assert.equal(page.sent.length, 0)
  assert.equal(page.win.sessionStorage.length, 0)

  page.start() // the next page of the site
  await wait(5000)
  assert.equal(page.sent.length, 0)
})

test('an opt-out in another tab stops events that already wait here', async () => {
  const page = openPage()
  page.start()
  page.win.localStorage.setItem('_wa_choice', 'off')
  await wait(5000)
  assert.equal(page.sent.length, 0)
})

test('an opt-out while a request is on the way cancels the repetition', async () => {
  const page = openPage()
  page.answers.push('silence')
  page.start()
  await wait(5000)
  page.analytics.disable()
  await wait(20_000) // the request runs into its timeout
  page.analytics.enable()
  await wait(600_000)
  assert.equal(page.sent.length, 2)
  assert.notEqual(page.sent[1]!.payload.batch_id, page.sent[0]!.payload.batch_id)
  assert.equal(page.sent[1]!.payload.dropped, 0)
})

const denied = () => {
  throw new DOMException('denied', 'SecurityError')
}
const blocks: Record<string, (win: Window & typeof globalThis) => void> = {
  'cannot be opened': (win) => {
    for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(win, name, { get: denied })
  },
  'is full': (win) => void (win.Storage.prototype.setItem = denied),
}
for (const [name, block] of Object.entries(blocks)) test(`storage that ${name}: still counts, still can be switched off`, async () => {
  const page = openPage()
  block(page.win)
  page.start()
  page.analytics.track('a')
  await wait(5000)
  assert.deepEqual(page.names(), ['page_view', 'a'])
  page.analytics.track('b')
  await wait(5000)
  assert.ok(page.sent[0]!.payload.session_id)
  assert.equal(page.sent[1]!.payload.session_id, page.sent[0]!.payload.session_id)
  page.analytics.disable()
  page.analytics.track('c')
  await wait(5000)
  assert.equal(page.sent.length, 2)
})
