import { onMessage } from './websocket.svelte'
import { tabState, type Tab } from './tabs.svelte'

export function onLiveEvents(
  tab: Tab,
  types: readonly string[],
  delayMs: number,
  onTrigger: () => void,
  onStop?: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const unsubscribe = onMessage((msg) => {
    if (tabState.current !== tab || timer || !types.includes(msg.type)) return
    timer = setTimeout(() => {
      timer = undefined
      if (tabState.current !== tab) return
      onTrigger()
    }, delayMs)
  })
  return () => {
    unsubscribe()
    clearTimeout(timer)
    timer = undefined
    onStop?.()
  }
}
