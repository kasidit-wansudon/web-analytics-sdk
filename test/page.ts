import { JSDOM } from 'jsdom'
import { mock } from 'node:test'
import { createAnalytics, type AnalyticsConfig, type AnalyticsEvent, type Payload } from '../src/index.ts'

export type Answer = number | 'offline' | 'silence' | { status: number; retryAfter: string }

export interface Sent {
  at: number
  init: RequestInit
  payload: Payload
}

/** Lets promises run; setImmediate is not one of the mocked timers. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

export async function wait(ms: number) {
  mock.timers.tick(ms)
  await settle()
}

/** A page in jsdom with a stopped clock and a server that answers what the test tells it to. */
export function openPage({ url = 'https://shop.example/', referrer = '', html = '' } = {}) {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 3, 11, 10) })
  const { window } = new JSDOM(`<title>Start</title>${html}`, { url, referrer: referrer || undefined })
  const win = window as unknown as Window & typeof globalThis
  const sent: Sent[] = []
  const answers: Answer[] = []

  Object.assign(win, {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    fetch: async (_: string, init: RequestInit) => {
      sent.push({ at: Date.now(), init, payload: JSON.parse(init.body as string) })
      const answer = answers.shift() ?? 204
      if (answer === 'offline') throw new TypeError('Failed to fetch')
      if (answer === 'silence') {
        return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
      }
      return typeof answer === 'number'
        ? new Response(null, { status: answer })
        : new Response(null, { status: answer.status, headers: { 'Retry-After': answer.retryAfter } })
    },
  })

  let visibility = 'visible'
  let height = 0
  Object.defineProperty(win.document, 'visibilityState', { get: () => visibility })
  Object.defineProperty(win.document, 'scrollingElement', { get: () => win.document.documentElement })
  Object.defineProperty(win.document.documentElement, 'scrollHeight', { get: () => height })

  const analytics = createAnalytics(win)
  return {
    win,
    analytics,
    sent,
    answers,
    start(config: Partial<AnalyticsConfig> = {}) {
      analytics.init({ endpoint: 'https://collect.example/collect', appId: 'shop', ...config })
    },
    events: (): AnalyticsEvent[] => sent.flatMap(({ payload }) => payload.events),
    names: () => sent.flatMap(({ payload }) => payload.events.map(({ event }) => event)),
    show(state: 'visible' | 'hidden') {
      visibility = state
      win.document.dispatchEvent(new win.Event('visibilitychange'))
    },
    /** The window of jsdom is 768 pixels high. */
    async scroll(top: number, pageHeight: number) {
      height = pageHeight
      win.document.documentElement.scrollTop = top
      win.dispatchEvent(new win.Event('scroll'))
      await wait(16)
    },
  }
}
