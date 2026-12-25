// Everything that leaves the page goes through this file.

export type Props = Record<string, unknown>
export type CleanProps = Record<string, string | number | boolean>

export interface UrlRules {
  /** Query parameters that may stay in the URL. All others are removed. */
  keepParams?: string[]
  /** Last word on the path, for example to turn `/orders/4711` into `/orders/:id`. */
  cleanPath?: (path: string) => string
}

const TEXT = 200
const URL_LENGTH = 1000
const MAX_PROPS = 30

// Anybody can choose the address of a page, so none of these may get slow on a hostile text: each run of
// characters is tried once, from its start, and the part behind the @ has a limit.
// john@example.com, also as john%40example.com
const EMAIL =
  /(?<![^\s@/?&=#"<>(),;:])[^\s@/?&=#"<>(),;:]+(?:@|%(?:25)*40)[^\s@/?&=#"<>(),;:]{1,250}\.[^\s@/?&=#"<>(),;:.]{2,}/g
// 13 digits or more: payment cards, national ids. Spaces and dashes between them do not help.
const LONG_NUMBER = /(?<![a-z\d])\d(?:(?:[ -]|%20)?\d){12,}(?![a-z\d])/gi
// +66 81 234 5678, +1 (555) 123-4567
const PHONE = /(?:\+|%2B)\d(?:(?:[ ().-]|%20){0,3}\d){7,14}(?![a-z\d])/gi

export function scrubText(text: string, length = TEXT): string {
  return text
    .slice(0, length * 20) // far behind the final cut, so that no half address is left before it
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[number]')
    .replace(LONG_NUMBER, '[number]')
    .slice(0, length)
}

export function cleanUrl(href: string, base: string, { keepParams = [], cleanPath }: UrlRules = {}): string {
  const url = new URL(href, base)
  let path = url.pathname
  if (cleanPath) {
    try {
      path = String(cleanPath(path))
    } catch {
      path = '/[hidden]' // a broken rule must not let the original through
    }
  }
  const kept = new URLSearchParams()
  for (const name of keepParams) {
    const value = url.searchParams.get(name)
    if (value !== null) kept.set(name, scrubText(value))
  }
  // user:password@ and #fragment are never copied
  return scrubText(url.origin + path, URL_LENGTH) + (kept.size ? `?${kept}` : '')
}

/** From other sites only the origin is kept: the path belongs to them. */
export function cleanReferrer(referrer: string, here: string, rules: UrlRules): string {
  if (!referrer) return ''
  const { origin } = new URL(referrer)
  return origin === new URL(here).origin ? cleanUrl(referrer, here, rules) : origin
}

/** Flat text, numbers and booleans. Objects are left out: nobody checks what is inside them. */
export function cleanProps(props: Props): CleanProps {
  const clean: CleanProps = {}
  for (const [key, value] of Object.entries(props).slice(0, MAX_PROPS)) {
    const name = scrubText(key, 64)
    if (typeof value === 'string') clean[name] = scrubText(value)
    else if (typeof value === 'boolean') clean[name] = value
    else if (Number.isFinite(value)) clean[name] = Math.abs(value as number) < 1e12 ? (value as number) : '[number]'
  }
  return clean
}
