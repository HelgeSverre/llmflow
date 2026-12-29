import { createLoader, createLoadState } from '$lib/load-state.svelte'
import { api } from '$lib/api/client'

export interface ModelStats {
  model: string
  request_count: number
  total_tokens: number
  prompt_tokens: number
  completion_tokens: number
  total_cost: number
  avg_duration_ms: number | null
}

export const modelStats = $state<ModelStats[]>([])

export const modelFilters = $state({ days: 0, sort: 'requests' })
export const modelScope = $state({ from: 0, to: 0, days: 0 })
export const modelsState = createLoadState()
const modelsLoader = createLoader(modelsState, 'Could not load models.')

export async function loadModels() {
  const days = modelFilters.days
  const to = Date.now()
  const from = days ? to - days * 86400000 : 0
  await modelsLoader.run(
    (signal) => api.get<ModelStats[]>(`/api/models?date_from=${from}&date_to=${to}`, { signal }),
    (data) => {
      modelScope.from = from
      modelScope.to = to
      modelScope.days = days
      modelStats.length = 0
      modelStats.push(...(data || []))
    },
  )
}
