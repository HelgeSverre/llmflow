import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('$lib/api/client', () => ({ api: { get: vi.fn() } }))
vi.mock('./websocket.svelte', () => ({ onMessage: vi.fn() }))

import { api } from '$lib/api/client'
import { onMessage } from './websocket.svelte'
import { initStatsSync, loadStats, stats } from './stats.svelte'
import { loadServices, services } from './services.svelte'
import { loadModels, modelFilters, modelScope, modelsState } from './models.svelte'
import {
  initMetricsSync,
  loadMetrics,
  loadMetricsSummary,
  metrics,
  metricsSummary,
} from './metrics.svelte'
import { tabState } from './tabs.svelte'

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  Object.assign(stats, {
    request_count: null,
    total_tokens: null,
    total_cost: null,
    avg_duration_ms: null,
  })
  services.values = []
  modelFilters.days = 0
  Object.assign(modelScope, { from: 0, to: 0, days: 0 })
  Object.assign(modelsState, { loading: false, loaded: false, error: '' })
  metrics.length = 0
  metricsSummary.length = 0
})

it('does not let a slow stats poll overwrite a newer WebSocket stats_update', async () => {
  let listener: Parameters<typeof onMessage>[0] | undefined
  vi.mocked(onMessage).mockImplementation((cb) => {
    listener = cb
    return () => {
      listener = undefined
    }
  })
  const stop = initStatsSync()
  let resolvePoll!: (v: unknown) => void
  vi.mocked(api.get).mockReturnValueOnce(new Promise((r) => (resolvePoll = r)))
  const poll = loadStats()

  listener?.({
    type: 'stats_update',
    payload: { request_count: 10, total_tokens: 500, total_cost: 0.5, avg_duration_ms: 40 },
  })
  expect(stats.request_count).toBe(10)

  resolvePoll({ request_count: 5, total_tokens: 100, total_cost: 0.1, avg_duration_ms: 20 })
  await poll
  expect(stats.request_count).toBe(10)
  stop()
})

it('deduplicates concurrent in-flight loadServices calls', async () => {
  let resolve!: (v: unknown) => void
  vi.mocked(api.get).mockReturnValueOnce(new Promise((r) => (resolve = r)))
  const a = loadServices()
  const b = loadServices()
  expect(api.get).toHaveBeenCalledTimes(1)
  resolve(['svc-a', 'svc-b'])
  await Promise.all([a, b])
  expect(services.values).toEqual(['svc-a', 'svc-b'])
})

it('keeps the previously loaded modelScope.days when a new time range fails', async () => {
  modelFilters.days = 7
  vi.mocked(api.get).mockResolvedValueOnce([])
  await loadModels()
  expect(modelScope.days).toBe(7)

  modelFilters.days = 90
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'))
  await loadModels()
  expect(modelScope.days).toBe(7)
  expect(modelsState.error).toBe('Could not load models.')
})

it('guards metrics live timer on active tab and invalidates pending loads on teardown', async () => {
  vi.useFakeTimers()
  tabState.current = 'metrics'
  let listener: Parameters<typeof onMessage>[0] | undefined
  vi.mocked(onMessage).mockImplementation((cb) => {
    listener = cb
    return () => {
      listener = undefined
    }
  })
  const stop = initMetricsSync()
  listener?.({ type: 'new_metric', payload: {} })
  // Switch away before timer fires — none of metrics, summary, or filter options should be fetched
  tabState.current = 'timeline'
  await vi.advanceTimersByTimeAsync(150)
  expect(api.get).not.toHaveBeenCalled()

  tabState.current = 'metrics'
  let resolveList!: (v: unknown) => void
  let resolveSummary!: (v: unknown) => void
  vi.mocked(api.get)
    .mockReturnValueOnce(new Promise((r) => (resolveList = r)))
    .mockReturnValueOnce(new Promise((r) => (resolveSummary = r)))
  const pList = loadMetrics()
  const pSummary = loadMetricsSummary()
  stop()
  resolveList({ metrics: [{ id: 'stale' }] })
  resolveSummary({ summary: [{ name: 'stale' }] })
  await Promise.all([pList, pSummary])
  expect(metrics).toEqual([])
  expect(metricsSummary).toEqual([])
  vi.useRealTimers()
})
