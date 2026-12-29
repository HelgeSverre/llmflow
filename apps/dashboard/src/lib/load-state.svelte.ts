export function createLoadState() {
  const state = $state({ loading: false, loaded: false, error: '' })
  return state
}

export type LoadState = ReturnType<typeof createLoadState>

export interface LoaderRunOptions {
  guard?: () => boolean
  resetOnStart?: boolean
  onError?: () => void
  onSettled?: () => void
}

export function createLoader(
  state: LoadState,
  errorMessage: string | ((error: unknown) => string),
) {
  let generation = 0
  let controller: AbortController | null = null

  function cancel() {
    generation++
    controller?.abort()
    controller = null
    state.loading = false
  }

  async function run<T>(
    task: (signal: AbortSignal) => Promise<T>,
    apply: (data: T) => void,
    options?: LoaderRunOptions,
  ): Promise<boolean> {
    const request = ++generation
    controller?.abort()
    if (options?.guard && !options.guard()) {
      controller = null
      state.loading = false
      return false
    }
    const nextController = new AbortController()
    controller = nextController
    state.loading = true
    if (options?.resetOnStart) {
      state.loaded = false
      state.error = ''
    }
    try {
      const data = await task(nextController.signal)
      if (request !== generation || (options?.guard && !options.guard())) return false
      apply(data)
      state.loaded = true
      state.error = ''
      return true
    } catch (error) {
      if (request !== generation || nextController.signal.aborted) return false
      state.error = typeof errorMessage === 'function' ? errorMessage(error) : errorMessage
      options?.onError?.()
      return false
    } finally {
      if (request === generation) {
        if (controller === nextController) controller = null
        state.loading = false
        options?.onSettled?.()
      }
    }
  }

  return { run, cancel }
}
