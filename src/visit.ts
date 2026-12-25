import { createStore } from './store.ts'

const IDLE = 30 * 60_000

/** 128 random bits. crypto.randomUUID would do, but it is missing on plain http pages. */
export const randomId = (): string => crypto.getRandomValues(new Uint32Array(4)).join('-')

/**
 * A random id that groups the events of one visit. It lives in sessionStorage, so it ends with the tab,
 * and it is replaced after 30 minutes without an event.
 */
export function createVisit(win: Window) {
  const store = createStore(() => win.sessionStorage, '_wa_visit')
  return {
    id(): string {
      const now = Date.now()
      const [id, seen] = (store.get() ?? '').split('.')
      const current = id && now - Number(seen) < IDLE ? id : randomId()
      store.set(`${current}.${now}`)
      return current
    },
    forget: () => store.set(null),
  }
}
