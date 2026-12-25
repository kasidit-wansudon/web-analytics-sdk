import { observeClicks, observeScroll, observeViews, type Observers } from './observe.ts'
import { createOutbox } from './outbox.ts'
import { cleanProps, cleanReferrer, cleanUrl, scrubText, type Props, type UrlRules } from './scrub.ts'
import { createStore } from './store.ts'
import { createVisit } from './visit.ts'

export interface AutoTrack {
  pageViews?: boolean
  clicks?: boolean
  scrollDepth?: boolean
}

export interface AnalyticsConfig extends UrlRules {
  endpoint: string
  appId: string
  /** What is tracked without a call. Default: page views only. */
  autoTrack?: AutoTrack
  /** Send as soon as this many events wait, 1 to 100. Default 10. */
  batchSize?: number
  /** Longest time an event waits, in milliseconds. Default 5000. */
  batchInterval?: number
  /** `false` sends no session id and writes nothing to sessionStorage. Default true. */
  session?: boolean
  /** Stay silent for browsers that send Global Privacy Control or Do Not Track. Default true. */
  respectSignals?: boolean
}

export interface Analytics {
  init(config: AnalyticsConfig): void
  track(event: string, props?: Props): void
  trackPageView(url: string, title?: string): void
  /** Properties that go with every following event, for example `{ plan: 'pro' }`. Not for ids of people. */
  setContext(props: Props): void
  flush(): Promise<void>
  disable(): void
  enable(): void
}

export function createAnalytics(win = globalThis.window as Window & typeof globalThis): Analytics {
  let config: AnalyticsConfig | undefined
  let outbox: ReturnType<typeof createOutbox> | undefined
  let stop: AbortController | undefined
  let resetScroll = () => {}
  let context: Props = {}
  let address = '' // where the browser is, as last seen by the automatic tracking
  let page = '' // the page events belong to
  let untitled: { title?: unknown } | undefined // properties of a page view whose title is not known yet
  const visit = createVisit(win)
  const choice = createStore(() => win.localStorage, '_wa_choice')

  // Read every time, so that an opt-out in one tab counts in all of them.
  function allowed(): boolean {
    const chosen = choice.get()
    if (chosen) return chosen === 'on'
    const { globalPrivacyControl, doNotTrack } = win.navigator as Navigator & { globalPrivacyControl?: boolean }
    return config?.respectSignals === false || !(globalPrivacyControl || doNotTrack === '1')
  }

  /** Analytics must never be the reason why a page breaks. */
  const safely =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A) => {
      try {
        if (config && allowed()) run(...args)
      } catch (error) {
        console.warn('[analytics]', error)
      }
    }

  function record(event: string, props: Props) {
    if (!event) throw new TypeError('an event needs a name')
    const properties = cleanProps({ ...context, ...props })
    outbox!.add(
      {
        event: scrubText(event, 100),
        url: page || cleanUrl(win.location.href, win.location.href, config),
        timestamp: new Date().toISOString(),
        properties,
      },
      config!.session === false ? undefined : visit.id(),
    )
    return properties
  }

  function forgetPage() {
    address = page = ''
    untitled = undefined
  }

  /**
   * Frameworks set the title after the address, so it is read late: when the page view is sent
   * or when the next one begins, whatever comes first.
   */
  function fillTitle() {
    if (untitled) untitled.title = scrubText(win.document.title)
  }

  function view(href: string, title?: string, again = false) {
    const url = cleanUrl(href, win.location.href, config)
    if (url === page && !again) {
      // The automatic view and the router hook report the same page: one view, best title.
      if (title) {
        if (untitled) untitled.title = scrubText(title)
        untitled = undefined
      }
      return
    }
    fillTitle()
    const referrer = again ? '' : page || cleanReferrer(win.document.referrer, win.location.href, config!)
    page = url
    resetScroll()
    const properties = record('page_view', { referrer, title: title ?? '' })
    untitled = title ? undefined : properties
  }

  const track = safely((event: string, props: Props = {}) => void record(event, props))
  const trackPageView = safely((url: string, title?: string) => view(url, title))

  const observers: Observers = {
    track,
    view: safely((again = false) => {
      // A router that only touches the query, the hash or its state object has not opened a page.
      const now = cleanUrl(win.location.href, win.location.href, config)
      if (now === address && !again) return
      address = now
      view((again && page) || now, undefined, again)
    }),
  }

  function start(signal: AbortSignal) {
    const { pageViews = true, clicks, scrollDepth } = config!.autoTrack ?? {}
    if (pageViews) observeViews(win, signal, observers)
    if (clicks) observeClicks(win, signal, observers)
    if (scrollDepth) resetScroll = observeScroll(win, signal, observers)
  }

  return {
    init(options) {
      if (!win) return // server-side rendering
      if (!options.endpoint || !options.appId) throw new TypeError('analytics: endpoint and appId are required')
      stop?.abort()
      outbox?.leave()
      resetScroll = () => {}
      forgetPage()
      config = options
      outbox = createOutbox(win, {
        ...options,
        batchSize: Math.min(Math.max(options.batchSize ?? 10, 1), 100),
        batchInterval: Math.max(options.batchInterval ?? 5000, 250),
        allowed,
        beforeSend: fillTitle,
      })
      const { signal } = (stop = new win.AbortController())
      const { document } = win
      const { leave, flush } = outbox

      // The last event a browser promises before it closes a page; `unload` often never comes.
      document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && leave(), { signal })

      // A page the browser loads in advance has not been seen by anybody yet.
      if ((document as { prerendering?: boolean }).prerendering) {
        document.addEventListener('prerenderingchange', () => (start(signal), flush()), { signal })
      } else start(signal)
    },
    track,
    trackPageView,
    setContext(props) {
      context = { ...props }
    },
    flush: async () => outbox?.flush(),
    disable() {
      choice.set('off')
      outbox?.clear()
      visit.forget()
      forgetPage()
    },
    enable() {
      choice.set('on')
      if (config && config.autoTrack?.pageViews !== false) observers.view()
    },
  }
}
