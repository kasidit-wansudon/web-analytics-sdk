import { createServer, type IncomingMessage, type Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import type { Payload } from '../src/outbox.ts'
import { cleanProps, cleanUrl, scrubText } from '../src/scrub.ts'

export interface CollectorOptions {
  /** SQLite file, or `:memory:`. */
  file: string
  /** App id → origins of the sites that may send for it. */
  apps: Record<string, string[]>
  keepParams?: string[]
}

export interface PageRow {
  day: string
  url: string
  views: number
  visits: number
}

const MAX_BODY = 64 * 1024
const DAY = 86_400_000

class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Receives the batches of the SDK. It writes down neither the IP address nor the user agent. */
export function createCollector({ file, apps, keepParams }: CollectorOptions) {
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS batches (
      id          TEXT PRIMARY KEY,
      received_at INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS batches_by_age ON batches (received_at);
    CREATE TABLE IF NOT EXISTS events (
      id          INTEGER PRIMARY KEY,
      app_id      TEXT NOT NULL,
      visit       TEXT,
      event       TEXT NOT NULL,
      url         TEXT NOT NULL,
      properties  TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_by_app ON events (app_id, event, occurred_at);
  `)
  const forgetBatches = db.prepare('DELETE FROM batches WHERE received_at < ?')
  const addBatch = db.prepare('INSERT OR IGNORE INTO batches VALUES (?, ?)')
  const addEvent = db.prepare(
    'INSERT INTO events (app_id, visit, event, url, properties, occurred_at) VALUES (?, ?, ?, ?, ?, ?)',
  )

  function store(payload: Payload, now: number) {
    const { app_id, batch_id, session_id, sent_at } = payload
    // How wrong the clock of the sender is. The same clock wrote every timestamp in the batch.
    const skew = now - Date.parse(sent_at)
    // Cleaned a second time: anybody can write to a public address, not only the SDK.
    const rows = payload.events.map(({ event, url, timestamp, properties }) => {
      const at = Math.min(Date.parse(timestamp) + skew, now)
      return [
        app_id,
        session_id ?? null,
        scrubText(event, 100),
        cleanUrl(url, url, { keepParams }),
        JSON.stringify(cleanProps(properties)),
        new Date(Math.max(at, now - DAY)).toISOString(),
      ] as const
    })
    db.exec('BEGIN IMMEDIATE')
    try {
      forgetBatches.run(now - 2 * DAY)
      // The page sends a batch again when the answer got lost. It must count once.
      if (addBatch.run(batch_id, now).changes) for (const row of rows) addEvent.run(...row)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const server: Server = createServer(async (request, response) => {
    const origin = request.headers.origin
    response.setHeader('Vary', 'Origin')
    if (origin && Object.values(apps).some((origins) => origins.includes(origin))) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Access-Control-Expose-Headers', 'Retry-After')
    }
    try {
      if (request.url !== '/collect') throw new Refused(404, 'not here')
      if (request.method !== 'POST') throw new Refused(405, 'POST only')
      const payload = check(await readBody(request))
      const origins = Object.hasOwn(apps, payload.app_id) ? apps[payload.app_id]! : []
      if (!origin || !origins.includes(origin)) throw new Refused(403, 'unknown app or origin')
      store(payload, Date.now())
      response.writeHead(204).end()
    } catch (error) {
      const refused = error instanceof Refused ? error : undefined
      if (!refused && !request.complete) return // the sender hung up
      if (!refused) console.error(error)
      // 503 and not 500: the batch is fine, the page should bring it again
      response.writeHead(refused?.status ?? 503, refused ? {} : { 'Retry-After': '30' })
      response.end(refused?.message)
    }
  })

  return {
    db,
    server,
    /** Views and visits per page and day (UTC). Visits need the session id. */
    pages: (app: string) =>
      db
        .prepare(
          `SELECT substr(occurred_at, 1, 10) AS day, url, count(*) AS views, count(DISTINCT visit) AS visits
           FROM events WHERE app_id = ? AND event = 'page_view' GROUP BY day, url ORDER BY day DESC, views DESC, url`,
        )
        .all(app) as unknown as PageRow[],
    events: (app: string) =>
      db.prepare('SELECT event, url, visit, properties, occurred_at FROM events WHERE app_id = ? ORDER BY id').all(app),
    close() {
      server.close()
      server.closeAllConnections()
      db.close()
    },
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    // A little too much is read to the end, or the sender would get no answer. Leaving the loop hangs up.
    if (size <= MAX_BODY) chunks.push(chunk)
    else if (size > 16 * MAX_BODY) break
  }
  if (size > MAX_BODY) throw new Refused(413, 'too large')
  return Buffer.concat(chunks).toString('utf8')
}

function check(body: string): Payload {
  const text = (value: unknown, max: number) => typeof value === 'string' && value !== '' && value.length <= max
  const time = (value: unknown) => text(value, 40) && !Number.isNaN(Date.parse(value as string))
  let payload: Payload
  try {
    payload = JSON.parse(body)
  } catch {
    throw new Refused(400, 'not JSON')
  }
  const sound =
    payload !== null &&
    typeof payload === 'object' &&
    text(payload.app_id, 50) &&
    text(payload.batch_id, 64) &&
    (payload.session_id === undefined || text(payload.session_id, 64)) &&
    time(payload.sent_at) &&
    Array.isArray(payload.events) &&
    payload.events.length <= 100 &&
    payload.events.every(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        text(item.event, 100) &&
        text(item.url, 4000) &&
        /^https?:/.test(item.url) &&
        URL.canParse(item.url) &&
        time(item.timestamp) &&
        item.properties !== null &&
        typeof item.properties === 'object',
    )
  if (!sound) throw new Refused(400, 'not a batch')
  return payload
}
