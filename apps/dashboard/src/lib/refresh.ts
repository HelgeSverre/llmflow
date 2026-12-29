import { tabState, type Tab } from './stores/tabs.svelte'
import { loadTimeline, selectTimelineItem, selectedItem } from './stores/timeline.svelte'
import {
  loadTraces,
  loadFilterOptions as loadTraceFilters,
  selectTrace,
  selectedTraceId,
} from './stores/traces.svelte'
import { loadServices } from './stores/services.svelte'
import { loadSessions, loadSession, sessionsState } from './stores/sessions.svelte'
import {
  loadLogs,
  loadFilterOptions as loadLogFilters,
  selectLog,
  selectedLogId,
} from './stores/logs.svelte'
import {
  loadMetrics,
  loadMetricsSummary,
  loadFilterOptions as loadMetricFilters,
} from './stores/metrics.svelte'
import { loadModels } from './stores/models.svelte'
import { loadAnalytics } from './stores/analytics.svelte'
import { loadStats } from './stores/stats.svelte'

const refreshers: Record<Tab, () => Promise<unknown>> = {
  timeline: () =>
    Promise.all([
      loadTimeline(),
      loadServices(),
      selectedItem.value ? selectTimelineItem(selectedItem.value) : undefined,
    ]),
  traces: () =>
    Promise.all([
      loadTraces(),
      loadTraceFilters(),
      loadServices(),
      selectedTraceId.value ? selectTrace(selectedTraceId.value) : undefined,
    ]),
  sessions: () =>
    sessionsState.view === 'detail' && sessionsState.selectedId
      ? loadSession(sessionsState.selectedId)
      : loadSessions(),
  logs: () =>
    Promise.all([
      loadLogs(),
      loadLogFilters(),
      selectedLogId.value ? selectLog(selectedLogId.value) : undefined,
    ]),
  metrics: () => Promise.all([loadMetrics(), loadMetricsSummary(), loadMetricFilters()]),
  models: loadModels,
  analytics: loadAnalytics,
}
export async function refreshActiveTab() {
  await Promise.all([loadStats(), refreshers[tabState.current]()])
}
