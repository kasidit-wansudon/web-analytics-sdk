/**
 * One text in web storage. Storage throws when it is blocked or the page is sandboxed; the text then
 * lives as long as the page. The storage is looked up late because the lookup is what throws.
 */
export function createStore(storage: () => Storage, key: string) {
  let memory: string | null = null
  return {
    get(): string | null {
      try {
        return storage().getItem(key) ?? memory
      } catch {
        return memory
      }
    },
    set(value: string | null) {
      memory = value
      try {
        if (value) storage().setItem(key, value)
        else storage().removeItem(key)
      } catch {}
    },
  }
}
