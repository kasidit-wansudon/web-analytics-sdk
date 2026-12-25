// What jsdom cannot show: real requests of a real browser between two sites. Needs Chrome or Chromium.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { chromium } from 'playwright-core'
import { startExample } from '../example/server.ts'

// The browser at CHROME_PATH, else an installed Chrome or Chromium, else the Chromium of Playwright
const executablePath = process.env.CHROME_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/opt/google/chrome/chrome',
  '/usr/bin/chromium',
  ...[process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].map((folder) => `${folder}/Google/Chrome/Application/chrome.exe`),
  chromium.executablePath(),
].find((path) => existsSync(path))
if (!executablePath) {
  console.error('No Chrome or Chromium found. Name one: CHROME_PATH=/path/to/chrome npm run test:chrome')
  process.exit(1)
}

const example = await startExample(Number(process.env.PORT ?? 4310))
const { shopUrl, collector } = example
const requests: { method: string; headers: IncomingHttpHeaders }[] = []
collector.server.prependListener('request', ({ method, headers }) => requests.push({ method: method!, headers }))

const browser = await chromium.launch({
  executablePath,
  // Playwright switches the back/forward cache off
  ignoreDefaultArgs: ['--disable-back-forward-cache'],
})

type Row = { event: string; url: string; visit: string; properties: string }
const rows = () => collector.events('tea-shop') as unknown as Row[]
const lines = () => rows().map(({ event, url }) => `${event} ${url.replace(shopUrl, '')}`)
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(done(), `${what}\n${lines().join('\n')}`)
}
async function check(name: string, run: () => Promise<void>) {
  await run()
  console.log('ok', name)
}

try {
  const context = await browser.newContext()
  // Cookies ignore the port, so this one would also go to the collector.
  await context.addCookies([{ name: 'login', value: 'secret', url: shopUrl }])
  const page = await context.newPage()

  await check('views, clicks and scrolling of a single-page app arrive', async () => {
    await page.goto(`${shopUrl}/?token=secret`)
    await page.click('text=Sencha')
    await page.click('text=Add to cart')
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
    await until(() => lines().length === 7, 'seven events')
    assert.deepEqual(lines(), [
      'page_view /',
      'page_view /tea/sencha',
      'add_to_cart /tea/sencha',
      ...Array(4).fill('scroll_depth /tea/sencha'),
    ])
    assert.deepEqual(
      rows()
        .filter(({ event }) => event === 'page_view')
        .map(({ properties }) => JSON.parse(properties).title),
      ['All teas · Tea shop', 'Sencha · Tea shop'],
    )
  })

  await check('requests carry no cookie and no address, and need no preflight', async () => {
    assert.ok(requests.length > 0)
    for (const { method, headers } of requests) {
      assert.equal(method, 'POST')
      assert.equal(headers.cookie, undefined)
      assert.equal(headers.referer, undefined)
    }
  })

  await check('a click right before the page is left is not lost', async () => {
    const before = rows().length
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[data-track]')!.click()
      location.href = '/about'
    })
    await until(() => lines().slice(before).join() === 'add_to_cart /tea/sencha,page_view /about', 'click, then /about')
    assert.equal(new Set(rows().map(({ visit }) => visit)).size, 1)
  })

  await check('the page that the back button brings back is counted', async () => {
    const before = rows().length
    const reasons: string[] = []
    const devtools = await context.newCDPSession(page)
    await devtools.send('Page.enable')
    devtools.on('Page.backForwardCacheNotUsed', (e) => reasons.push(...e.notRestoredExplanations.map(({ reason }) => reason)))
    await page.goBack({ waitUntil: 'commit' })
    await until(() => lines()[before] === 'page_view /tea/sencha', 'view after going back')
    const restored = await page.evaluate(
      () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type,
    )
    await devtools.detach()
    // The windowless chrome-headless-shell has no such cache for any page; there only the view is checked.
    if (reasons.includes('BackForwardCacheDisabledForDelegate')) return console.log('-- this browser has no back/forward cache: restoring not checked')
    assert.equal(restored, 'navigate') // a page loaded again would say back_forward
  })

  await check('events of an offline phase arrive once, later', async () => {
    const before = rows().length
    await context.setOffline(true)
    await page.click('text=Add to cart')
    await page.waitForTimeout(1500)
    assert.equal(rows().length, before)
    await context.setOffline(false)
    await until(() => rows().length > before, 'the click')
    await page.waitForTimeout(1500)
    assert.deepEqual(lines().slice(before), ['add_to_cart /tea/sencha'])
  })

  await check('closing the tab sends what waits', async () => {
    const before = rows().length
    await page.click('text=Oolong')
    await page.close({ runBeforeUnload: true })
    await until(() => lines()[before] === 'page_view /tea/oolong', 'last view')
  })

  await check('an opt-out holds for the next page and the next tab', async () => {
    const other = await context.newPage()
    await other.goto(`${shopUrl}/about`)
    await other.click('text=Do not count me')
    const before = rows().length
    await other.goto(`${shopUrl}/tea/sencha`)
    const third = await context.newPage()
    await third.goto(shopUrl)
    await third.waitForTimeout(1500)
    assert.deepEqual(lines().slice(before), [])
  })
} finally {
  await browser.close()
  example.stop()
}
