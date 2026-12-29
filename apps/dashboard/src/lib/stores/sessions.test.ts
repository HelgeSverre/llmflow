import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('$lib/api/client', () => ({ api: { get: vi.fn() } }))
import { api } from '$lib/api/client'
import {
  isSessionLoading,
  loadSession,
  loadSessions,
  sessionDetailState,
  sessionsListState,
  sessionsState,
} from './sessions.svelte'

function pending() {
  let resolve!: (value: unknown) => void
  let reject!: (error: Error) => void
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  vi.mocked(api.get).mockReturnValueOnce(promise)
  return { resolve, reject }
}

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  sessionsState.selected = null
  sessionsState.selectedId = null
  sessionsState.view = 'list'
  sessionsState.list = []
  sessionsState.total = 0
  sessionsState.offset = 0
  sessionsState.q = ''
  Object.assign(sessionsListState, { loading: false, loaded: false, error: '' })
  Object.assign(sessionDetailState, { loading: false, loaded: false, error: '' })
})

for (const sameId of [false, true]) {
  for (const fail of [false, true]) {
    for (const oldFirst of [false, true]) {
      it(`ignores obsolete ${fail ? 'failure' : 'success'} for ${sameId ? 'same' : 'different'} session, finishing ${oldFirst ? 'first' : 'last'}`, async () => {
        const old = pending()
        const first = loadSession('a')
        const current = pending()
        const second = loadSession(sameId ? 'a' : 'b')
        const settleOld = async () => {
          if (fail) old.reject(new Error('obsolete'))
          else old.resolve({ session_id: 'old' })
          await first
        }
        if (oldFirst) {
          await settleOld()
          expect(sessionDetailState.loading).toBe(true)
          expect(sessionsState.selected).toBeNull()
          expect(sessionDetailState.error).toBe('')
        }
        current.resolve({ session_id: 'current' })
        await second
        if (!oldFirst) await settleOld()
        expect(sessionsState.selected?.session_id).toBe('current')
        expect(sessionDetailState.error).toBe('')
        expect(sessionDetailState.loading).toBe(false)
      })
    }
  }
}

it('retains the current failure when an obsolete request later succeeds', async () => {
  const old = pending()
  const first = loadSession('a')
  const current = pending()
  const second = loadSession('b')
  current.reject(new Error('current failure'))
  await second
  old.resolve({ session_id: 'old' })
  await first
  expect(sessionsState.selected).toBeNull()
  expect(sessionDetailState.error).toBe('current failure')
  expect(sessionDetailState.loading).toBe(false)
})

it('isolates list and detail errors from each other', async () => {
  const listReq = pending()
  const pList = loadSessions()
  listReq.reject(new Error('list down'))
  await pList
  expect(sessionsListState.error).toBe('list down')
  expect(sessionDetailState.error).toBe('')

  const detailReq = pending()
  const pDetail = loadSession('s1')
  expect(isSessionLoading('s1')).toBe(true)
  detailReq.reject(new Error('detail down'))
  await pDetail
  expect(sessionDetailState.error).toBe('detail down')
  expect(sessionDetailState.loading).toBe(false)
  expect(sessionsListState.error).toBe('list down')
})

it('live refresh retains the requested page while pagination is pending', async () => {
  sessionsState.offset = 0
  const old = pending()
  const first = loadSessions(50, 50)
  const current = pending()
  const second = loadSessions()
  expect(api.get).toHaveBeenLastCalledWith(
    '/api/sessions?limit=50&offset=50',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  )
  current.resolve({ sessions: [{ session_id: 'page-two' }], total: 100 })
  await second
  old.resolve({ sessions: [{ session_id: 'obsolete' }], total: 100 })
  await first
  expect(sessionsState.offset).toBe(50)
  expect(sessionsState.list[0].session_id).toBe('page-two')
})

it('clamps pagination offset and reloads when total shrinks below offset', async () => {
  vi.mocked(api.get)
    .mockResolvedValueOnce({ sessions: [], total: 40 })
    .mockResolvedValueOnce({ sessions: [{ session_id: 'page-one' }], total: 40 })

  await loadSessions(50, 50)
  expect(sessionsState.offset).toBe(0)
  expect(sessionsState.total).toBe(40)
  expect(sessionsState.list[0].session_id).toBe('page-one')
  expect(api.get).toHaveBeenLastCalledWith(
    '/api/sessions?limit=50&offset=0',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  )
})

it('resets offset to 0 when total shrinks to 0', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ sessions: [], total: 0 })
  await loadSessions(50, 50)
  expect(sessionsState.offset).toBe(0)
  expect(sessionsState.total).toBe(0)
  expect(sessionsState.list).toEqual([])
  expect(api.get).toHaveBeenCalledTimes(1)
})
