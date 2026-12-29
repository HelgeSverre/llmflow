import { createLoader, createLoadState } from '$lib/load-state.svelte'
import { api } from '$lib/api/client'
import { onLiveEvents } from './live'
import { tabState } from './tabs.svelte'

export interface Metric {
  id: string
  timestamp: number
  name: string
  metric_type: string
  value_int: number | null
  value_double: number | null
  histogram_data: string | null
  service_name: string | null
  unit: string | null
}

export interface MetricSummary {
  unit?: string
  first_seen?: number
  last_seen?: number
  name: string
  metric_type: string
  service_name?: string
  data_points: number
  sum_int: number | null
  avg_value: number | null
  sum_value: number | null
}

export interface MetricFilters {
  name: string
  service_name: string
  metric_type: string
}

export interface MetricFilterOptions {
  names: string[]
  services: string[]
}

export const metrics = $state<Metric[]>([])
export const metricsSummary = $state<MetricSummary[]>([])
export const metricFilters = $state<MetricFilters>({
  name: '',
  service_name: '',
  metric_type: '',
})
export const filterOptions = $state<MetricFilterOptions>({
  names: [],
  services: [],
})

function metricQuery() {
  const params = new URLSearchParams()
  for (const field of ['name', 'service_name', 'metric_type'] as const) {
    if (metricFilters[field]) params.set(field, metricFilters[field])
  }
  return params
}

export const metricsState = createLoadState()
const listLoader = createLoader(metricsState, 'Could not load metrics.')

export async function loadMetrics() {
  await listLoader.run(
    (signal) => {
      const params = metricQuery()
      params.set('limit', '100')
      return api.get<{ metrics: Metric[] }>(`/api/metrics?${params}`, { signal })
    },
    (data) => {
      metrics.length = 0
      metrics.push(...(data.metrics || []))
    },
    { guard: () => tabState.current === 'metrics' },
  )
}

export const metricSummaryState = createLoadState()
const summaryLoader = createLoader(metricSummaryState, 'Could not load metric summaries.')

export async function loadMetricsSummary() {
  await summaryLoader.run(
    (signal) => {
      const params = metricQuery()
      params.set('aggregation', 'summary')
      return api.get<{ summary: MetricSummary[] }>(`/api/metrics?${params}`, { signal })
    },
    (data) => {
      metricsSummary.length = 0
      metricsSummary.push(...(data.summary || []))
    },
    { guard: () => tabState.current === 'metrics' },
  )
}

export async function loadFilterOptions() {
  try {
    const data = await api.get<{ names?: string[]; services?: string[] }>('/api/metrics/filters')
    filterOptions.names = data.names || []
    filterOptions.services = data.services || []
  } catch (e) {
    console.error('Failed to load metric filter options:', e)
  }
}

export function reloadMetrics() {
  void loadMetrics()
  void loadMetricsSummary()
}

export function clearFilters() {
  metricFilters.name = ''
  metricFilters.service_name = ''
  metricFilters.metric_type = ''
  reloadMetrics()
}

export function initMetricsSync() {
  return onLiveEvents(
    'metrics',
    ['new_metric'],
    100,
    () => {
      void loadMetrics()
      void loadMetricsSummary()
      void loadFilterOptions()
    },
    () => {
      listLoader.cancel()
      summaryLoader.cancel()
    },
  )
}
