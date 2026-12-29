// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
vi.mock('$lib/api/client', () => ({
  ApiError: class ApiError extends Error {
    constructor(public status: number) {
      super(`API error: ${status}`)
    }
  },
  api: {
    get: vi.fn(async (url: string) => {
      if (url.startsWith('/api/sessions')) return { sessions: [], total: 0 }
      if (url.startsWith('/api/logs/filters')) return { services: [], event_names: [] }
      if (url.startsWith('/api/logs')) return { logs: [] }
      if (url.startsWith('/api/metrics/filters')) return { names: [], services: [] }
      if (url.startsWith('/api/metrics')) return { metrics: [], summary: [] }
      if (url.startsWith('/api/analytics')) return { daily: [], by_service: [], by_model: [] }
      return []
    }),
  },
}))
vi.mock('$lib/stores/websocket.svelte', () => ({
  connectionStatus: { value: 'connected' },
  onMessage: vi.fn(() => vi.fn()),
}))
import { api, ApiError } from '$lib/api/client'
import { onMessage } from '$lib/stores/websocket.svelte'
import { tabState } from '$lib/stores/tabs.svelte'
import { sessionsListState, sessionDetailState, sessionsState } from '$lib/stores/sessions.svelte'
import { selectedTrace, selectedTraceId, tracesDetailState } from '$lib/stores/traces.svelte'
import { logs, logsDetailState, selectedLog, selectedLogId } from '$lib/stores/logs.svelte'
import TracesTab from './traces/TracesTab.svelte'
import LogsTab from './logs/LogsTab.svelte'
import TimelineTab from './timeline/TimelineTab.svelte'
import SessionsTab from './sessions/SessionsTab.svelte'
import MetricsTab from './metrics/MetricsTab.svelte'
import ModelsTab from './models/ModelsTab.svelte'
import AnalyticsTab from './analytics/AnalyticsTab.svelte'
import CorrelationActions from './shared/CorrelationActions.svelte'
import TraceDetail from './traces/TraceDetail.svelte'
import Messages from './trace-viewer/Messages.svelte'
import CopyButton from './shared/CopyButton.svelte'
import SessionDetail from './sessions/SessionDetail.svelte'
import LogsTable from './logs/LogsTable.svelte'
import LogDetail from './logs/LogDetail.svelte'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  sessionsState.view = 'list'
  sessionsState.q = ''
  sessionsState.selected = null
  sessionsState.selectedId = null
  Object.assign(sessionsListState, { loading: false, loaded: false, error: '' })
  Object.assign(sessionDetailState, { loading: false, loaded: false, error: '' })
  selectedTraceId.value = null
  selectedTrace.value = null
  Object.assign(tracesDetailState, { loading: false, loaded: false, error: '' })
  logs.length = 0
  selectedLogId.value = null
  selectedLog.value = null
  Object.assign(logsDetailState, { loading: false, loaded: false, error: '' })
  vi.clearAllMocks()
})

for (const [tab, Component] of [
  ['traces', TracesTab],
  ['logs', LogsTab],
  ['timeline', TimelineTab],
  ['sessions', SessionsTab],
] as const) {
  it(`${tab} cancels pending search and removes its live listener on unmount`, async () => {
    vi.useFakeTimers()
    tabState.current = tab
    const component = mount(Component, { target: document.body })
    flushSync()
    await Promise.resolve()
    const input = document.querySelector('input') as HTMLInputElement
    input.value = 'pending search'
    flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })))
    const unsubscribe = vi.mocked(onMessage).mock.results.at(-1)!.value
    await unmount(component)
    vi.mocked(api.get).mockClear()
    await vi.advanceTimersByTimeAsync(400)
    expect(api.get).not.toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
}

it('inactive tabs do not issue fetches on mount', async () => {
  tabState.current = 'analytics'
  const components = [
    mount(TimelineTab, { target: document.body }),
    mount(TracesTab, { target: document.body }),
    mount(LogsTab, { target: document.body }),
    mount(MetricsTab, { target: document.body }),
    mount(ModelsTab, { target: document.body }),
    mount(SessionsTab, { target: document.body }),
  ]
  flushSync()
  await Promise.resolve()
  expect(api.get).not.toHaveBeenCalled()
  for (const c of components) await unmount(c)
})

it('filter changes issue a single fetch without re-triggering tab activation effects', async () => {
  tabState.current = 'traces'
  const traces = mount(TracesTab, { target: document.body })
  flushSync()
  await Promise.resolve()
  vi.mocked(api.get).mockClear()
  const statusSelect = document.querySelector(
    '[data-testid="traces-status-filter"]',
  ) as HTMLSelectElement
  statusSelect.value = 'error'
  flushSync(() => statusSelect.dispatchEvent(new Event('change', { bubbles: true })))
  await Promise.resolve()
  expect(vi.mocked(api.get).mock.calls.map((c) => c[0])).toEqual([
    expect.stringMatching(/^\/api\/spans\?.*status=error/),
  ])
  await unmount(traces)

  tabState.current = 'analytics'
  const analytics = mount(AnalyticsTab, { target: document.body })
  flushSync()
  await Promise.resolve()
  vi.mocked(api.get).mockClear()
  const daysSelect = document.querySelector(
    '[data-testid="analytics-days-filter"]',
  ) as HTMLSelectElement
  daysSelect.value = '7'
  flushSync(() => daysSelect.dispatchEvent(new Event('change', { bubbles: true })))
  await Promise.resolve()
  expect(vi.mocked(api.get).mock.calls.map((c) => c[0])).toEqual(['/api/analytics?days=7'])
  await unmount(analytics)
})

it('CorrelationActions skips trace_id fetch when exact span has session_id, uses limit=50 otherwise, and surfaces 500s', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({
    trace: { id: 'span-1', session_id: 'sess-1' },
  })
  const c1 = mount(CorrelationActions, {
    target: document.body,
    props: { traceId: 'trace-1', spanId: 'span-1' },
  })
  flushSync()
  await Promise.resolve()
  await Promise.resolve()
  expect(vi.mocked(api.get).mock.calls.map((c) => c[0])).toEqual(['/api/spans/span-1'])
  await unmount(c1)

  vi.mocked(api.get).mockClear()
  vi.mocked(api.get)
    .mockRejectedValueOnce(new ApiError(404))
    .mockResolvedValueOnce([{ id: 'sibling-1', session_id: 'sess-2' }])
  const c2 = mount(CorrelationActions, {
    target: document.body,
    props: { traceId: 'trace-2', spanId: 'evicted-span' },
  })
  flushSync()
  await Promise.resolve()
  await Promise.resolve()
  expect(vi.mocked(api.get).mock.calls.map((c) => c[0])).toEqual([
    '/api/spans/evicted-span',
    '/api/spans?trace_id=trace-2&limit=50',
  ])
  await unmount(c2)

  vi.mocked(api.get).mockClear()
  vi.mocked(api.get).mockRejectedValueOnce(new ApiError(500))
  const c3 = mount(CorrelationActions, {
    target: document.body,
    props: { traceId: 'trace-3', spanId: 'boom-span' },
  })
  flushSync()
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('Could not resolve this trace.')
  })
  expect(vi.mocked(api.get)).toHaveBeenCalledTimes(1)
  await unmount(c3)
})

it('CorrelationActions Open session with SessionsTab mounted fetches session detail only once', async () => {
  tabState.current = 'logs'
  const sessions = mount(SessionsTab, { target: document.body })
  vi.mocked(api.get).mockResolvedValueOnce({
    trace: { id: 'span-1', session_id: 'sess-open' },
  })
  const actions = mount(CorrelationActions, {
    target: document.body,
    props: { traceId: 'trace-1', spanId: 'span-1' },
  })
  flushSync()
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('Open session')
  })

  vi.mocked(api.get).mockClear()
  let resolveSession!: (v: unknown) => void
  vi.mocked(api.get).mockReturnValueOnce(new Promise((r) => (resolveSession = r)))
  const openBtn = Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'Open session',
  ) as HTMLButtonElement
  openBtn.click()
  flushSync()
  await tick()
  expect(vi.mocked(api.get).mock.calls.map((c) => c[0])).toEqual(['/api/sessions/sess-open'])

  resolveSession({
    session_id: 'sess-open',
    traces: [],
    summary: { cost: 0, tokens: 0, spans: 0, errors: 0 },
  })
  await tick()
  await unmount(actions)
  await unmount(sessions)
})

it('Messages omits raw JSON dump for OpenAI tool_calls and shows Anthropic tool_use_id', async () => {
  const c = mount(Messages, {
    target: document.body,
    props: {
      value: [
        { role: 'assistant', content: null, tool_calls: [{ id: 'tc1', name: 'search' }] },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_42', content: 'result ok' }],
        },
      ],
    },
  })
  flushSync()
  const articles = document.querySelectorAll('article')
  expect(articles).toHaveLength(2)
  // First article should only have one <pre> (the Tool calls block, not a duplicate raw JSON dump)
  expect(articles[0].querySelectorAll('pre')).toHaveLength(1)
  expect(articles[0].textContent).toContain('Tool calls')
  expect(articles[1].textContent).toContain('Tool response: toolu_42')
  expect(articles[1].textContent).toContain('result ok')
  await unmount(c)
})

it('CopyButton auto-clears Copied status after 2s and clears timers on unmount', async () => {
  vi.useFakeTimers()
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  const c = mount(CopyButton, {
    target: document.body,
    props: { value: 'id-1', label: 'span ID' },
  })
  flushSync()
  const button = document.querySelector('button') as HTMLButtonElement
  button.click()
  await vi.advanceTimersByTimeAsync(0)
  await tick()
  expect(document.body.textContent).toContain('Copied')
  await vi.advanceTimersByTimeAsync(2000)
  await tick()
  expect(document.body.textContent).not.toContain('Copied')
  await unmount(c)
})

it('SessionDetail does not show Loading when a session detail load fails', async () => {
  sessionsState.selectedId = 's-fail'
  sessionDetailState.error = 'Could not load session.'
  sessionDetailState.loading = false
  const c = mount(SessionDetail, {
    target: document.body,
    props: { onOpenTrace: vi.fn() },
  })
  flushSync()
  expect(document.body.textContent).toContain('Could not load session.')
  expect(document.body.textContent).not.toContain('Loading…')
  await unmount(c)
})

it('LogsTable and LogDetail format literal "null" log bodies cleanly', async () => {
  logs.push({ id: 'l1', timestamp: Date.now(), severity_text: 'INFO', body: 'null' })
  const table = mount(LogsTable, { target: document.body })
  flushSync()
  expect(document.querySelector('[data-testid="log-body-preview"]')?.textContent?.trim()).toBe('-')
  expect(document.querySelector('[data-testid="log-time"]')?.getAttribute('title')).toBeTruthy()
  await unmount(table)

  selectedLogId.value = 'l1'
  selectedLog.value = { id: 'l1', timestamp: Date.now(), severity_text: 'INFO', body: 'null' }
  logsDetailState.loaded = true
  const detail = mount(LogDetail, { target: document.body })
  flushSync()
  expect(document.querySelector('[data-testid="log-body"]')?.textContent).toBe('No body captured.')
  await unmount(detail)
})

it('TraceDetail aborts in-flight replay on unmount and parses non-JSON error responses safely', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  selectedTraceId.value = 'span-1'
  selectedTrace.value = {
    spans: [
      {
        id: 'span-1',
        trace_id: 't1',
        parent_id: null,
        timestamp: 100,
        span_name: 'root',
        duration_ms: 10,
        replay_unavailable_reason: null,
        children: [],
      },
    ],
  }
  tracesDetailState.loaded = true

  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response('<html>502 Bad Gateway</html>', { status: 502 }))
  vi.stubGlobal('fetch', fetchMock)

  const c = mount(TraceDetail, { target: document.body })
  flushSync()
  const btn = document.querySelector('.replay-bar button') as HTMLButtonElement
  expect(btn.disabled).toBe(false)
  btn.click()
  await vi.waitFor(() => {
    expect(document.querySelector('.replay-bar [role="alert"]')?.textContent).toContain(
      'Replay failed (502)',
    )
  })

  // Start another replay and unmount mid-flight to verify AbortSignal is aborted
  let replaySignal: AbortSignal | undefined
  fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
    replaySignal = init?.signal ?? undefined
    return new Promise(() => {})
  })
  btn.click()
  flushSync()
  expect(replaySignal?.aborted).toBe(false)
  await unmount(c)
  expect(replaySignal?.aborted).toBe(true)
})
