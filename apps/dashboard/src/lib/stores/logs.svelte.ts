import { createLoader, createLoadState } from '$lib/load-state.svelte'
import { api } from '$lib/api/client'
import { onLiveEvents } from './live'

export interface Log {
  id: string
  timestamp: number
  severity_text: string
  severity_number?: number
  service_name?: string
  event_name?: string
  body?: string
  trace_id?: string
  span_id?: string
  attributes?: Record<string, unknown>
  resource_attributes?: Record<string, unknown>
}

export interface LogFilters {
  q: string
  service_name: string
  event_name: string
  severity_min: number | null
}

export interface FilterOptions {
  services: string[]
  event_names: string[]
}

export const logs = $state<Log[]>([])
export const selectedLogId = $state<{ value: string | null }>({ value: null })
export const selectedLog = $state<{ value: Log | null }>({ value: null })
export const logFilters = $state<LogFilters>({
  q: '',
  service_name: '',
  event_name: '',
  severity_min: null,
})
export const filterOptions = $state<FilterOptions>({
  services: [],
  event_names: [],
})

export const logsState = createLoadState()
const listLoader = createLoader(logsState, 'Could not load logs.')

export async function loadLogs() {
  await listLoader.run(
    (signal) => {
      const params = new URLSearchParams({ limit: '100' })
      if (logFilters.q) params.set('q', logFilters.q)
      if (logFilters.service_name) params.set('service_name', logFilters.service_name)
      if (logFilters.event_name) params.set('event_name', logFilters.event_name)
      if (logFilters.severity_min != null)
        params.set('severity_min', String(logFilters.severity_min))
      return api.get<{ logs: Log[] }>(`/api/logs?${params}`, { signal })
    },
    (data) => {
      logs.length = 0
      logs.push(...(data.logs || []))
    },
  )
}

export async function loadFilterOptions() {
  try {
    const data = await api.get<{ services?: string[]; event_names?: string[] }>('/api/logs/filters')
    filterOptions.services = data.services || []
    filterOptions.event_names = data.event_names || []
  } catch (e) {
    console.error('Failed to load log filter options:', e)
  }
}

export const logsDetailState = createLoadState()
const detailLoader = createLoader(logsDetailState, 'Could not load this log.')

export async function selectLog(id: string) {
  const isSameLog = selectedLogId.value === id && selectedLog.value !== null
  selectedLogId.value = id
  if (!isSameLog) selectedLog.value = null
  await detailLoader.run(
    (signal) => api.get<Log>(`/api/logs/${encodeURIComponent(id)}`, { signal }),
    (log) => {
      selectedLog.value = log
    },
    {
      resetOnStart: !isSameLog,
      onError: () => {
        if (!isSameLog) selectedLog.value = null
      },
    },
  )
}

export function clearSelection() {
  detailLoader.cancel()
  selectedLogId.value = null
  selectedLog.value = null
  logsDetailState.loaded = false
  logsDetailState.error = ''
}

export function clearFilters() {
  logFilters.q = ''
  logFilters.service_name = ''
  logFilters.event_name = ''
  logFilters.severity_min = null
  void loadLogs()
}

export function initLogsSync() {
  // WebSocket summaries omit searchable fields and may truncate the body.
  return onLiveEvents(
    'logs',
    ['new_log'],
    50,
    () => {
      void loadLogs()
      void loadFilterOptions()
    },
    () => {
      listLoader.cancel()
      detailLoader.cancel()
    },
  )
}
