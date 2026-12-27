/** Hands on only the last of many quick changes, for values that are costly to save. */
export interface Still<T> {
  /** Handed on once nothing newer has come for a moment. */
  set(value: T): void
  /** Hands on now what is still waiting. */
  flush(): void
}

export function whenStill<T>(send: (value: T) => void, ms = 200): Still<T> {
  let waiting: { value: T } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    clearTimeout(timer)
    const last = waiting
    waiting = null
    if (last) send(last.value)
  }
  return {
    flush,
    set(value) {
      waiting = { value }
      clearTimeout(timer)
      timer = setTimeout(flush, ms)
    }
  }
}
