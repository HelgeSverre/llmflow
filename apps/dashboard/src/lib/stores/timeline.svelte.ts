import { createLoader, createLoadState } from '$lib/load-state.svelte'
import type { Log } from './logs.svelte'
import type { TraceDetail } from './traces.svelte'
import { api } from '$lib/api/client'
import { getDateRange } from '$lib/utils/format'
import { onLiveEvents } from './live'
import { tabState } from './tabs.svelte'

export interface TimelineItem {
  id: string
  type: 'trace' | 'log'
  timestamp: number
  title: string
  subtitle?: string
  model?: string
  service_name?: string
  status?: string
  duration_ms?: number
  tokens?: number
  cost?: number
  severity_text?: string
  data?: Record<string, unknown>
}

export interface TimelineFilters {
  q: string
  service_name: string
  type: string
  dateRange: string
}

export const timelineItems = $state<TimelineItem[]>([])
export const selectedItem = $state<{ value: TimelineItem | null }>({ value: null })
export const selectedItemData = $state<{ value: TraceDetail | Log | null }>({ value: null })
export const selectedItemError = $state({ value: '' })
export const relatedLogs = $state<Log[]>([])
export const timelineFilters = $state<TimelineFilters>({
  q: '',
  service_name: '',
  type: '',
  dateRange: '',
})

export const timelineState = createLoadState()
const listLoader = createLoader(timelineState, 'Could not load timeline.')

export async function loadTimeline() {
  await listLoader.run(
    (signal) => {
      const params = new URLSearchParams({ limit: '100' })
      if (timelineFilters.q) params.set('q', timelineFilters.q)
      if (timelineFilters.service_name) params.set('service_name', timelineFilters.service_name)
      if (timelineFilters.type) params.set('type', timelineFilters.type)

      const from = getDateRange(timelineFilters.dateRange)
      if (from) params.set('date_from', String(from))

      return api.get<TimelineItem[]>(`/api/timeline?${params}`, { signal })
    },
    (data) => {
      timelineItems.length = 0
      timelineItems.push(...(data || []))
    },
    { guard: () => tabState.current === 'timeline' },
  )
}

let selectionRequest = 0
let selectionController: AbortController | null = null

function cancelSelectionRequest() {
  selectionRequest++
  selectionController?.abort()
  selectionController = null
}

export async function selectTimelineItem(item: TimelineItem) {
  const isSameItem =
    selectedItem.value?.id === item.id &&
    selectedItem.value?.type === item.type &&
    selectedItemData.value !== null
  const request = ++selectionRequest
  selectionController?.abort()
  const controller = new AbortController()
  selectionController = controller
  selectedItem.value = item
  if (!isSameItem) {
    selectedItemData.value = null
    relatedLogs.length = 0
  }
  selectedItemError.value = ''
  let loadedPrimary = false
  try {
    if (item.type === 'trace') {
      const detail = await api.get<TraceDetail>(`/api/spans/${encodeURIComponent(item.id)}`, {
        signal: controller.signal,
      })
      if (request !== selectionRequest) return
      selectedItemData.value = detail
      loadedPrimary = true
      if (detail.trace.trace_id) {
        const result = await api.get<{ logs: Log[] }>(
          `/api/logs?trace_id=${encodeURIComponent(detail.trace.trace_id)}&limit=10`,
          { signal: controller.signal },
        )
        if (request === selectionRequest) {
          relatedLogs.length = 0
          relatedLogs.push(...(result.logs || []))
        }
      } else {
        relatedLogs.length = 0
      }
    } else {
      const detail = await api.get<Log>(`/api/logs/${encodeURIComponent(item.id)}`, {
        signal: controller.signal,
      })
      if (request === selectionRequest) {
        selectedItemData.value = detail
        relatedLogs.length = 0
      }
    }
  } catch (e) {
    if (request !== selectionRequest || controller.signal.aborted) return
    selectedItemError.value = loadedPrimary
      ? 'Could not load related logs.'
      : 'Could not load details.'
    console.error('Failed to load timeline item:', e)
  } finally {
    if (selectionController === controller) selectionController = null
  }
}

export function clearSelection() {
  cancelSelectionRequest()
  selectedItem.value = null
  selectedItemData.value = null
  selectedItemError.value = ''
  relatedLogs.length = 0
}

export function clearFilters() {
  timelineFilters.q = ''
  timelineFilters.service_name = ''
  timelineFilters.type = ''
  timelineFilters.dateRange = ''
  void loadTimeline()
}

export function initTimelineSync() {
  return onLiveEvents(
    'timeline',
    ['new_trace', 'new_span', 'new_log'],
    50,
    () => {
      void loadTimeline()
    },
    () => {
      listLoader.cancel()
      cancelSelectionRequest()
    },
  )
}
