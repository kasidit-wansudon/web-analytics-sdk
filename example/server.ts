import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createCollector } from '../collector/collector.ts'

// The shop and the collector have different ports, so for the browser they are different sites.
export async function startExample(port: number, file = ':memory:') {
  const shopUrl = `http://localhost:${port}`
  const collectorUrl = `http://localhost:${port + 1}`
  const collector = createCollector({ file, apps: { 'tea-shop': [shopUrl] } })
  const script = await readFile(new URL('../dist/analytics.min.js', import.meta.url))
  const page = (await readFile(new URL('shop.html', import.meta.url), 'utf8')).replace('%COLLECTOR%', collectorUrl)

  const shop = createServer((request, response) => {
    const { pathname } = new URL(request.url!, shopUrl)
    if (pathname === '/analytics.min.js') {
      response.setHeader('Content-Type', 'text/javascript').end(script)
    } else if (pathname === '/report') {
      const report = { pages: collector.pages('tea-shop'), events: collector.events('tea-shop') }
      response.setHeader('Content-Type', 'application/json').end(JSON.stringify(report, null, 2))
    } else if (/^\/(about|tea\/\w+)?$/.test(pathname)) {
      response.setHeader('Content-Type', 'text/html; charset=utf-8').end(page)
    } else response.writeHead(404).end()
  })

  await Promise.all([
    new Promise<void>((ready) => shop.listen(port, 'localhost', ready)),
    new Promise<void>((ready) => collector.server.listen(port + 1, 'localhost', ready)),
  ])
  return {
    shopUrl,
    collector,
    stop() {
      shop.close()
      shop.closeAllConnections()
      collector.close()
    },
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const { shopUrl } = await startExample(Number(process.env.PORT ?? 4310))
  console.log(`Shop:   ${shopUrl}\nReport: ${shopUrl}/report`)
}
