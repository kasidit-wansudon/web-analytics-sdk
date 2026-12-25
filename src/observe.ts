import type { Props } from './scrub.ts'

export interface Observers {
  /** The address changed, or the page came back from the back/forward cache (`again`). */
  view: (again?: boolean) => void
  track: (event: string, props: Props) => void
}

const DEPTHS = [25, 50, 75, 100]

export function observeViews(win: Window, signal: AbortSignal, { view }: Observers) {
  // Routers change the address without any event, so the two functions they use are wrapped.
  // They stay wrapped after a second init: somebody else may have wrapped them in the meantime.
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = win.history[name]
    win.history[name] = function (...args) {
      original.apply(this, args)
      if (!signal.aborted) view()
    }
  }
  win.addEventListener('popstate', () => view(), { signal })
  win.addEventListener('pageshow', (event) => event.persisted && view(true), { signal })
  view()
}

export function observeClicks(win: Window, signal: AbortSignal, { track }: Observers) {
  // Capture on window: runs before a handler of the page can stop the event or leave the page.
  win.addEventListener(
    'click',
    (event) => {
      const element = event.composedPath().find((node) => (node as Element).hasAttribute?.('data-track')) as
        | Element
        | undefined
      if (!element) return
      const props: Props = {}
      for (const { name, value } of element.attributes) {
        if (name.startsWith('data-track-')) props[name.slice(11).replaceAll('-', '_')] = value
      }
      track(element.getAttribute('data-track') || 'click', props)
    },
    { capture: true, signal },
  )
}

/** Returns a function that starts counting from the top again, for the next page view. */
export function observeScroll(win: Window, signal: AbortSignal, { track }: Observers): () => void {
  let reached = 0
  let frame = 0
  win.addEventListener(
    'scroll',
    () => {
      frame ||= win.requestAnimationFrame(() => {
        frame = 0
        const page = win.document.scrollingElement
        const room = page ? page.scrollHeight - win.innerHeight : 0
        if (!page || room <= 0) return
        // +1: with zoom or a fractional pixel ratio the last pixel is never reached
        const percent = ((page.scrollTop + 1) / room) * 100
        for (; reached < DEPTHS.length && percent >= DEPTHS[reached]!; reached++) {
          track('scroll_depth', { depth: DEPTHS[reached] })
        }
      })
    },
    { passive: true, signal },
  )
  return () => {
    win.cancelAnimationFrame(frame)
    frame = reached = 0
  }
}
