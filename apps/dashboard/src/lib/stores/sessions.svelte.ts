import { createLoader, createLoadState } from '$lib/load-state.svelte'
import { api } from '$lib/api/client'
import { onLiveEvents } from './live'

export interface SessionSummary {
  session_id: string
  first_seen: number
  last_seen: number
  trace_count: number
  total_cost: number
  total_tokens: number
  agent_name: string | null
  service_name: string | null
}

export interface SessionDetail {
  session_id: string
  traces: Array<{
    trace_id: string
    root_span_id: string
    name?: string
    service_name?: string
    error_span_id?: string
    started_at: number
    ended_at: number
    cost: number
    tokens: number
    span_count: number
    has_error: number
  }>
  summary: { cost: number; tokens: number; spans: number; errors: number }
}

export const sessionsListState = createLoadState()
export const sessionDetailState = createLoadState()

export const sessionsState = $state({
  list: [] as SessionSummary[],
  total: 0,
  q: '',
  view: 'list' as 'list' | 'detail',
  limit: 50,
  offset: 0,
  selected: null as SessionDetail | null,
  selectedId: null as string | null,
})

const listLoader = createLoader(sessionsListState, (e) =>
  e instanceof Error ? e.message : 'Could not load sessions.',
)
const detailLoader = createLoader(sessionDetailState, (e) =>
  e instanceof Error ? e.message : 'Could not load session.',
)

let pendingPage: { limit: number; offset: number } | null = null

export async function loadSessions(
  limit = pendingPage?.limit ?? sessionsState.limit,
  offset = pendingPage?.offset ?? sessionsState.offset,
) {
  if (sessionsState.view === 'list') detailLoader.cancel()
  pendingPage = { limit, offset }
  let reloadOffset: number | null = null
  const ok = await listLoader.run(
    (signal) =>
      api.get<{ sessions: SessionSummary[]; total: number }>(
        `/api/sessions?limit=${limit}&offset=${offset}${sessionsState.q ? `&q=${encodeURIComponent(sessionsState.q)}` : ''}`,
        { signal },
      ),
    (r) => {
      sessionsState.limit = limit
      sessionsState.total = r.total
      if (r.total === 0) {
        sessionsState.offset = 0
        sessionsState.list = []
      } else if (offset >= r.total) {
        const clamped = Math.floor((r.total - 1) / limit) * limit
        sessionsState.offset = clamped
        sessionsState.list = r.sessions
        if (r.sessions.length === 0 && clamped !== offset) reloadOffset = clamped
      } else {
        sessionsState.offset = offset
        sessionsState.list = r.sessions
      }
    },
    {
      onSettled: () => {
        pendingPage = null
      },
    },
  )
  if (ok && reloadOffset !== null) {
    await loadSessions(limit, reloadOffset)
  }
}

export async function loadSession(id: string) {
  listLoader.cancel()
  pendingPage = null
  sessionsState.view = 'detail'
  const isSameSession = sessionsState.selectedId === id && sessionsState.selected !== null
  if (!isSameSession) sessionsState.selected = null
  sessionsState.selectedId = id
  await detailLoader.run(
    (signal) => api.get<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`, { signal }),
    (detail) => {
      sessionsState.selected = detail
    },
    { resetOnStart: !isSameSession },
  )
}

export function isSessionLoading(id: string): boolean {
  return sessionDetailState.loading && sessionsState.selectedId === id
}

export function initSessionsSync(refresh: () => void) {
  return onLiveEvents('sessions', ['new_trace', 'new_span'], 50, refresh, () => {
    listLoader.cancel()
    pendingPage = null
    detailLoader.cancel()
  })
}
