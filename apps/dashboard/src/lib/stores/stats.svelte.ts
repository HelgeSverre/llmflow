import { api } from '$lib/api/client'
import { onMessage } from './websocket.svelte'

export interface Stats {
  request_count: number | null
  total_tokens: number | null
  total_cost: number | null
  avg_duration_ms: number | null
}

export const stats = $state<Stats>({
  request_count: null,
  total_tokens: null,
  total_cost: null,
  avg_duration_ms: null,
})

let statsVersion = 0
let statsController: AbortController | null = null

export async function loadStats() {
  const version = ++statsVersion
  statsController?.abort()
  const controller = new AbortController()
  statsController = controller
  try {
    const data = await api.get<Stats>('/api/stats', { signal: controller.signal })
    if (version !== statsVersion) return
    Object.assign(stats, data)
  } catch (e) {
    if (version !== statsVersion || controller.signal.aborted) return
    console.error('Failed to load stats:', e)
  } finally {
    if (statsController === controller) statsController = null
  }
}

export function initStatsSync() {
  return onMessage((msg) => {
    if (msg.type === 'stats_update' && msg.payload) {
      statsVersion++
      statsController?.abort()
      statsController = null
      Object.assign(stats, msg.payload)
    }
  })
}
