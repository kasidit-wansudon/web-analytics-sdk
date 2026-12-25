import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnalytics } from '../src/index.ts'
import { openPage, wait } from './page.ts'

const paths = (page: ReturnType<typeof openPage>) =>
  page
    .events()
    .filter(({ event }) => event === 'page_view')
    .map(({ url }) => url.replace('https://shop.example', ''))

test('one view per page of a single-page app, not per change of the address', async () => {
  const page = openPage()
  page.start()
  const { history } = page.win
  history.replaceState({ scroll: 0 }, '')
  history.pushState(null, '', '/teas')
  history.replaceState(null, '', '/teas?sort=price')
  history.pushState(null, '', '/teas?sort=price#top')
  history.pushState(null, '', '/teas/sencha')
  history.pushState(null, '', '/teas')
  await wait(5000)
  assert.deepEqual(paths(page), ['/', '/teas', '/teas/sencha', '/teas'])
  assert.deepEqual(
    page.events().map(({ properties }) => properties.referrer),
    ['', 'https://shop.example/', 'https://shop.example/teas', 'https://shop.example/teas/sencha'],
  )
})

test('the back button is a view', async () => {
  const page = openPage()
  page.start()
  page.win.history.pushState(null, '', '/teas')
  const arrived = new Promise((resolve) => page.win.addEventListener('popstate', resolve))
  page.win.history.back()
  await wait(0)
  await arrived
  await wait(5000)
  assert.deepEqual(paths(page), ['/', '/teas', '/'])
})

test('router hook and automatic tracking together count once, and the title of the hook wins', async () => {
  const page = openPage()
  page.start()
  page.win.history.pushState(null, '', '/teas')
  page.analytics.trackPageView('/teas?sort=price', 'All teas')
  page.analytics.trackPageView('/teas') // React runs effects twice in development
  page.win.document.title = 'Something later'
  await wait(5000)
  assert.deepEqual(paths(page), ['/', '/teas'])
  assert.equal(page.events()[1]!.properties.title, 'All teas')
})

test('hash routers report by hand and are not counted a second time', async () => {
  const page = openPage()
  page.start({ autoTrack: { pageViews: true, clicks: true } })
  page.win.history.pushState(null, '', '#/teas')
  page.analytics.trackPageView('/teas')
  page.win.history.pushState(null, '', '#/teas?sort=price')
  page.analytics.track('liked')
  await wait(5000)
  assert.deepEqual(paths(page), ['/', '/teas'])
  assert.equal(page.events()[2]!.url, 'https://shop.example/teas')
})

test('a title that is set after the navigation belongs to the right page', async () => {
  const page = openPage()
  page.start()
  page.win.document.title = 'Home, ann@example.com'
  page.win.history.pushState(null, '', '/teas')
  page.win.document.title = 'Teas'
  await wait(5000)
  assert.deepEqual(
    page.events().map(({ properties }) => properties.title),
    ['Home, [email]', 'Teas'],
  )
})

test('a title that was given is kept', async () => {
  const page = openPage()
  page.start({ autoTrack: { pageViews: false } })
  page.analytics.trackPageView('/teas', 'All teas')
  await wait(5000)
  assert.equal(page.events()[0]!.properties.title, 'All teas')
})

test('a page restored from the back/forward cache is a new view of the same page', async () => {
  const page = openPage()
  page.start()
  const restored = (persisted: boolean) =>
    page.win.dispatchEvent(Object.assign(new page.win.Event('pageshow'), { persisted }))
  page.win.history.pushState(null, '', '#/teas')
  page.analytics.trackPageView('/teas')
  restored(false)
  restored(true)
  await wait(5000)
  assert.deepEqual(paths(page), ['/', '/teas', '/teas'])
  assert.equal(page.events()[2]!.properties.referrer, '') // nobody knows where the visitor was meanwhile
})

test('a page loaded in advance counts when it is shown, and not at all if it never is', async () => {
  const page = openPage()
  Object.defineProperty(page.win.document, 'prerendering', { value: true, configurable: true })
  page.start()
  page.analytics.track('ready')
  await wait(60_000)
  assert.equal(page.sent.length, 0)
  Object.defineProperty(page.win.document, 'prerendering', { value: false })
  page.win.document.dispatchEvent(new page.win.Event('prerenderingchange'))
  await wait(5000)
  assert.deepEqual(page.names().sort(), ['page_view', 'ready'])
  assert.equal(page.events().find(({ event }) => event === 'page_view')!.timestamp, '2026-04-11T10:01:00.000Z')
})

test('events of a page loaded in advance are sent when it is shown, without automatic views too', async () => {
  const page = openPage()
  Object.defineProperty(page.win.document, 'prerendering', { value: true, configurable: true })
  page.start({ autoTrack: { pageViews: false } })
  page.analytics.track('ready')
  await wait(60_000)
  Object.defineProperty(page.win.document, 'prerendering', { value: false })
  page.win.document.dispatchEvent(new page.win.Event('prerenderingchange'))
  assert.deepEqual(page.names(), ['ready'])
})

test('a second init() replaces the first one', async () => {
  const page = openPage({ html: '<button data-track="buy">Buy</button>' })
  page.start({ autoTrack: { clicks: true }, appId: 'old' })
  page.start({ autoTrack: { clicks: true }, appId: 'new' })
  await wait(0)
  assert.deepEqual(page.sent.map(({ payload }) => payload.app_id), ['old']) // sent before it was replaced
  page.sent.length = 0
  page.win.history.pushState(null, '', '/teas')
  page.win.document.querySelector('button')!.click()
  await wait(5000)
  assert.deepEqual(page.names(), ['page_view', 'page_view', 'buy'])
  assert.deepEqual(page.sent.map(({ payload }) => payload.app_id), ['new'])

  page.start({ autoTrack: { pageViews: false } })
  page.sent.length = 0
  page.win.history.pushState(null, '', '/about')
  await wait(5000)
  assert.equal(page.sent.length, 0)
})

test('clicks: name and properties come from the attributes, never from the content', async () => {
  const page = openPage({
    html: `<div data-track="outer">
      <button data-track="add_to_cart" data-track-product-id="123" data-track-list="top-10"><b>Ann's basket</b></button>
      <i>beside</i>
    </div>
    <input data-track value="secret">
    <p>nothing</p>`,
  })
  page.start({ autoTrack: { pageViews: false, clicks: true } })
  const { document } = page.win
  document.querySelector('button')!.addEventListener('click', (event) => event.stopImmediatePropagation())
  for (const selector of ['b', 'i', 'input', 'p']) document.querySelector<HTMLElement>(selector)!.click()
  await wait(5000)
  assert.deepEqual(
    page.events().map(({ event, properties }) => [event, properties]),
    [
      ['add_to_cart', { product_id: '123', list: 'top-10' }],
      ['outer', {}],
      ['click', {}],
    ],
  )
})

test('clicks inside a shadow root are found', async () => {
  const page = openPage({ html: '<my-card></my-card>' })
  const root = page.win.document.querySelector('my-card')!.attachShadow({ mode: 'open' })
  root.innerHTML = '<button data-track="open_card">Open</button>'
  page.start({ autoTrack: { pageViews: false, clicks: true } })
  root.querySelector('button')!.click()
  await wait(5000)
  assert.deepEqual(page.names(), ['open_card'])
})

test('scroll depth: every mark once per page view, skipped marks included', async () => {
  const page = openPage()
  const depths = () => page.events().filter(({ event }) => event === 'scroll_depth').map(({ properties }) => properties.depth)
  page.start({ autoTrack: { scrollDepth: true } })
  await page.scroll(100, 1768) // 10 % of the 1000 pixels that can be scrolled
  await page.scroll(600, 1768)
  await page.scroll(0, 1768)
  await page.scroll(999, 1768) // half a pixel is often missing at the end
  await wait(5000)
  assert.deepEqual(depths(), [25, 50, 75, 100])

  page.win.history.pushState(null, '', '/teas')
  await page.scroll(300, 1768)
  await wait(5000)
  assert.deepEqual(depths(), [25, 50, 75, 100, 25])
})

test('a page without a scrollbar reports no depth', async () => {
  const page = openPage()
  page.start({ autoTrack: { pageViews: false, scrollDepth: true } })
  await page.scroll(0, 700)
  await wait(5000)
  assert.equal(page.sent.length, 0)
})

test('context goes with every event and the event has the last word', async () => {
  const page = openPage()
  page.analytics.setContext({ plan: 'pro', country: 'TH' })
  page.start({ autoTrack: { pageViews: false } })
  page.analytics.track('export', { country: 'MX' })
  await wait(5000)
  assert.deepEqual(page.events()[0]!.properties, { plan: 'pro', country: 'MX' })
})

test('on a server without a window every call does nothing', async () => {
  const analytics = createAnalytics(undefined)
  analytics.init({ endpoint: '/collect', appId: 'shop' })
  analytics.track('a')
  analytics.trackPageView('/')
  analytics.disable()
  analytics.enable()
  await analytics.flush()
})
