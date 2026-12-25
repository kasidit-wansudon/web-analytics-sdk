import type { CleanProps } from './scrub.ts'
import { randomId } from './visit.ts'

export interface AnalyticsEvent {
  event: string
  url: string
  timestamp: string
  properties: CleanProps
}

export interface Payload {
  app_id: string
  batch_id: string
  session_id?: string
  sent_at: string
  /** Events the page had to throw away since the last batch. */
  dropped: number
  events: AnalyticsEvent[]
}

interface Waiting {
  event: AnalyticsEvent
  visit: string | undefined
  bytes: number
}

interface Batch {
  payload: Omit<Payload, 'sent_at'>
  bytes: number
}

export interface OutboxOptions {
  endpoint: string
  appId: string
  batchSize: number
  batchInterval: number
  /** Asked before every request. `false` empties the outbox. */
  allowed: () => boolean
  /** Called before events are put into a batch. */
  beforeSend: () => void
}

// Browsers refuse keepalive requests when more than 64 KiB of them are on the way.
const MAX_BYTES = 60_000
const MAX_WAITING = 1000
const MAX_FAILED = 20
const TIMEOUT = 20_000
const LONGEST_PAUSE = 5 * 60_000
// Also keeps setTimeout away from its limit of 2^31 ms, behind which it fires at once.
const DAY = 24 * 3_600_000

/** Holds events, sends them in batches and keeps a batch, with its id, until the server has answered. */
export function createOutbox(win: Window & typeof globalThis, options: OutboxOptions) {
  let waiting: Waiting[] = []
  let failed: Batch[] = []
  let dropped = 0
  let failures = 0
  let generation = 0
  let flying = 0
  let timer: number | undefined
  let busy = false
  let running: Promise<void> | undefined

  function clear() {
    generation++
    waiting = []
    failed = []
    dropped = failures = 0
    sleep()
  }

  function sleep() {
    win.clearTimeout(timer)
    timer = undefined
  }

  function lose({ payload }: Batch) {
    dropped += payload.events.length + payload.dropped
  }

  function wake(after: number) {
    timer ??= win.setTimeout(() => {
      timer = undefined
      void flush()
    }, Math.min(after, DAY))
  }

  function add(event: AnalyticsEvent, visit: string | undefined) {
    waiting.push({ event, visit, bytes: new Blob([JSON.stringify(event)]).size })
    if (waiting.length > MAX_WAITING) {
      waiting.shift()
      dropped++
    }
    wake(options.batchInterval)
    // While the server is failing only the timer sends: a busy page must not hammer it.
    if (waiting.length >= options.batchSize && !failures) void flush()
  }

  /** The next batch, no longer owned by the outbox. One batch never mixes two visits. */
  function take(budget: number): Batch | undefined {
    if (failed[0]) return failed[0].bytes <= budget ? failed.shift() : undefined
    const visit = waiting[0]?.visit
    let bytes = 1000 // room for the envelope and a late title
    let count = 0
    for (const item of waiting) {
      if (count >= options.batchSize || item.visit !== visit || bytes + item.bytes > budget) break
      bytes += item.bytes
      count++
    }
    if (!count) return
    const events = waiting.splice(0, count).map(({ event }) => event)
    const payload = { app_id: options.appId, batch_id: randomId(), session_id: visit, dropped, events }
    dropped = 0
    return { payload, bytes }
  }

  /** Resolves to true when the server is done with the batch, whether it liked it or not. */
  async function send(batch: Batch): Promise<boolean> {
    const born = generation
    const payload: Payload = { ...batch.payload, sent_at: new Date().toISOString() }
    const abort = new win.AbortController()
    const deadline = win.setTimeout(() => abort.abort(), TIMEOUT)
    let status = 0 // no answer: offline, blocked or timed out
    let retryAfter = 0
    flying += batch.bytes
    try {
      const response = await win.fetch(options.endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
        // text/plain needs no CORS preflight, which a closing page has no time for
        headers: { 'Content-Type': 'text/plain' },
        keepalive: true,
        credentials: 'omit', // navigator.sendBeacon has no such switch and always sends cookies
        referrerPolicy: 'no-referrer', // the Referer header would repeat the uncleaned URL
        signal: abort.signal,
      })
      status = response.status
      const header = response.headers.get('Retry-After')! // seconds or a date
      retryAfter = Number(header) * 1000 || Date.parse(header) - Date.now() || 0
    } catch {}
    win.clearTimeout(deadline)
    flying -= batch.bytes
    if (born !== generation) return true // opted out in the meantime

    if (status >= 200 && status < 300) failures = 0
    else if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
      lose(batch) // sending the same thing again will not help
    } else {
      failed.push(batch)
      if (failed.length > MAX_FAILED) lose(failed.shift()!)
      failures++
      const pause = Math.min(options.batchInterval * 2 ** failures, LONGEST_PAUSE)
      sleep()
      wake(Math.max(retryAfter, pause * (0.5 + Math.random() / 2)))
      return false
    }
    return true
  }

  function ready(): boolean {
    if (!options.allowed()) clear()
    else if (!(win.document as { prerendering?: boolean }).prerendering) {
      options.beforeSend()
      return true
    }
    return false
  }

  async function sendAll() {
    busy = true
    let batch: Batch | undefined
    while (ready() && (batch = take(MAX_BYTES)) && (await send(batch)));
    busy = false // in the same step as the last look into the queue, so no event falls between
  }

  /** Sends everything, one batch after the other, and stops at the first failure. */
  const flush = () => (busy ? running : (running = sendAll()))

  /** The page may be gone in a moment: send what fits at once, without waiting for answers. */
  function leave() {
    let budget = MAX_BYTES - flying
    let batch: Batch | undefined
    while (ready() && (batch = take(budget))) {
      budget -= batch.bytes
      void send(batch)
    }
  }

  return { add, flush, leave, clear }
}
