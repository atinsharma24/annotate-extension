// Tiny pure debounce-scheduler. Used by the content assembly to coalesce a
// burst of annotation mutations into a single trailing auto-capture: schedule()
// (re)arms the timer, so the callback fires once after `delayMs` of quiet;
// cancel() drops any pending call (navigation / teardown).
export interface Debouncer {
  /** (Re)arm the timer — resets the quiet period on every call. */
  schedule(): void
  /** Drop any pending call without firing it. */
  cancel(): void
}

export function createDebouncer(fn: () => void, delayMs: number): Debouncer {
  let timer: ReturnType<typeof setTimeout> | null = null
  return {
    schedule(): void {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        fn()
      }, delayMs)
    },
    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}
