import { createLoader, createLoadState } from '$lib/load-state.svelte'
import { api } from '$lib/api/client'

export interface DailyStats {
  date: string
  request_count: number
  tokens: number
  prompt_tokens: number
  completion_tokens: number
  cost: number
}

export interface ServiceCost {
  service_name: string
  provider: string
  total_cost: number
  request_count: number
}

export interface ModelCost {
  model: string
  total_cost: number
  request_count: number
}

export interface Analytics {
  daily: DailyStats[]
  by_service: ServiceCost[]
  by_model: ModelCost[]
}

export const analytics = $state<Analytics>({
  daily: [],
  by_service: [],
  by_model: [],
})
export const analyticsDays = $state<{ value: number }>({ value: 30 })

export const analyticsState = createLoadState()
const analyticsLoader = createLoader(analyticsState, 'Could not load analytics.')

export async function loadAnalytics() {
  const days = analyticsDays.value
  await analyticsLoader.run(
    (signal) => api.get<Analytics>(`/api/analytics?days=${days}`, { signal }),
    (data) => {
      analytics.daily = data.daily || []
      analytics.by_service = data.by_service || []
      analytics.by_model = data.by_model || []
    },
  )
}
