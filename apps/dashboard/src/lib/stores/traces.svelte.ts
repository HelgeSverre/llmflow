import { createLoader, createLoadState } from '$lib/load-state.svelte'
import { api } from '$lib/api/client'
import { getDateRange } from '$lib/utils/format'
import { onLiveEvents } from './live'
import { tabState } from './tabs.svelte'
import type { TraceTree, TraceTreeSpan } from '$lib/trace/tree'

export interface Trace {
  has_child_error?: boolean
  session_id?: string
  trace_id?: string
  input?: unknown
  output?: unknown
  attributes?: Record<string, unknown>
  id: string
  timestamp: number
  duration_ms: number | null
  provider?: string
  model?: string
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  estimated_cost?: number
  status?: number
  error?: string
  span_type?: string
  span_name?: string
  service_name?: string
}

export interface TraceDetail {
  trace: Trace
  request?: {
    method: string
    path: string
    headers: Record<string, string>
    body: unknown
  }
  response?: {
    status: number
    headers: Record<string, string>
    body: unknown
  }
  spans?: TraceTreeSpan[]
  partial?: boolean
}

export interface SelectedTrace {
  spans: TraceTreeSpan[]
  partial?: boolean
  trace?: TraceTree['trace']
}

export interface TraceFilters {
  q: string
  model: string
  status: string
  service_name: string
  dateFrom?: number
  dateTo?: number
  dateRange: string
}

export interface TraceFilterOptions {
  models: string[]
}

export const traces = $state<Trace[]>([])
export const selectedTraceId = $state<{ value: string | null }>({ value: null })
export const selectedTrace = $state<{ value: SelectedTrace | null }>({ value: null })
export const traceFilters = $state<TraceFilters>({
  q: '',
  model: '',
  status: '',
  service_name: '',
  dateRange: '',
})
export const filterOptions = $state<TraceFilterOptions>({
  models: [],
})

export const tracesState = createLoadState()
const listLoader = createLoader(tracesState, 'Could not load traces.')

export async function loadTraces() {
  await listLoader.run(
    (signal) => {
      const params = new URLSearchParams({ limit: '50' })
      if (traceFilters.q) params.set('q', traceFilters.q)
      if (traceFilters.model) params.set('model', traceFilters.model)
      if (traceFilters.status) params.set('status', traceFilters.status)

      const from =
        traceFilters.dateRange === 'custom'
          ? traceFilters.dateFrom
          : getDateRange(traceFilters.dateRange)
      if (traceFilters.service_name) params.set('service_name', traceFilters.service_name)
      if (traceFilters.dateRange === 'custom' && traceFilters.dateTo)
        params.set('date_to', String(traceFilters.dateTo))
      if (from) params.set('date_from', String(from))

      return api.get<Trace[]>(`/api/spans?${params}`, { signal })
    },
    (data) => {
      traces.length = 0
      traces.push(...(data || []))
    },
    { guard: () => tabState.current === 'traces' },
  )
}

export async function loadFilterOptions() {
  try {
    const data = await api.get<{ model: string }[]>('/api/models')
    filterOptions.models = data.map((m) => m.model).filter(Boolean)
  } catch (e) {
    console.error('Failed to load trace filter options:', e)
  }
}

export const tracesDetailState = createLoadState()
const detailLoader = createLoader(tracesDetailState, 'Could not load this trace.')

export async function selectTrace(id: string) {
  const isSameTrace = selectedTraceId.value === id && selectedTrace.value !== null
  selectedTraceId.value = id
  if (!isSameTrace) selectedTrace.value = null
  await detailLoader.run(
    (signal) => api.get<TraceTree>(`/api/spans/${encodeURIComponent(id)}/tree`, { signal }),
    (tree) => {
      selectedTrace.value = {
        spans: tree.spans || [],
        partial: tree.trace?.partial,
        trace: tree.trace,
      }
    },
    {
      resetOnStart: !isSameTrace,
      onError: () => {
        if (!isSameTrace) selectedTrace.value = null
      },
    },
  )
}

export function clearSelection() {
  detailLoader.cancel()
  selectedTraceId.value = null
  selectedTrace.value = null
  tracesDetailState.loaded = false
  tracesDetailState.error = ''
}

export function clearFilters() {
  traceFilters.q = ''
  traceFilters.model = ''
  traceFilters.status = ''
  traceFilters.dateRange = ''
  traceFilters.service_name = ''
  traceFilters.dateFrom = undefined
  traceFilters.dateTo = undefined
  void loadTraces()
}

export function initTracesSync() {
  // Summaries lack searchable bodies. Reload the authoritative filtered query.
  return onLiveEvents(
    'traces',
    ['new_trace', 'new_span'],
    100,
    () => {
      void loadTraces()
    },
    () => {
      listLoader.cancel()
      detailLoader.cancel()
    },
  )
}
