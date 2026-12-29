import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('$lib/api/client', () => ({ api: { get: vi.fn() } }))
vi.mock('./websocket.svelte', () => ({ onMessage: vi.fn() }))
import { api } from '$lib/api/client'
import { onMessage } from './websocket.svelte'
import { tabState } from './tabs.svelte'
import {
  clearSelection,
  initLogsSync,
  loadLogs,
  logs,
  logsDetailState,
  logFilters,
  selectLog,
  selectedLog,
  selectedLogId,
} from './logs.svelte'

afterEach(() => vi.useRealTimers())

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
  clearSelection()
  logs.length = 0
  Object.assign(logFilters, { q: '', service_name: '', event_name: '', severity_min: null })
  tabState.current = 'logs'
})

it('ignores a list response for an older filter', async () => {
  const old = pending()
  logFilters.service_name = 'old'
  const first = loadLogs()
  const current = pending()
  logFilters.service_name = 'new'
  const second = loadLogs()
  current.resolve({ logs: [{ id: 'new' }] })
  await second
  old.resolve({ logs: [{ id: 'old' }] })
  await first
  expect(logs.map((row) => row.id)).toEqual(['new'])
})

for (const sameId of [true, false]) {
  for (const fail of [true, false]) {
    it(`ignores obsolete detail ${fail ? 'error' : 'success'} for ${sameId ? 'same' : 'different'} ID`, async () => {
      const old = pending()
      const first = selectLog('a')
      const current = pending()
      const second = selectLog(sameId ? 'a' : 'b')
      current.resolve({ id: 'current' })
      await second
      if (fail) old.reject(new Error('obsolete'))
      else old.resolve({ id: 'old' })
      await first
      expect(selectedLog.value?.id).toBe('current')
      expect(selectedLogId.value).toBe(sameId ? 'a' : 'b')
    })
  }
}
it('deselection invalidates pending detail', async () => {
  const old = pending()
  const first = selectLog('a')
  clearSelection()
  old.resolve({ id: 'old' })
  await first
  expect(selectedLog.value).toBeNull()
  expect(selectedLogId.value).toBeNull()
})

it('teardown removes the live listener and invalidates pending list and detail', async () => {
  vi.useFakeTimers()
  let listener: Parameters<typeof onMessage>[0] | undefined
  const unsubscribe = vi.fn(() => {
    listener = undefined
  })
  vi.mocked(onMessage).mockImplementation((callback) => {
    listener = callback
    return unsubscribe
  })
  const stop = initLogsSync()
  listener?.({ type: 'new_log', payload: { id: 'live', service_name: 'app' } })
  vi.mocked(api.get)
    .mockResolvedValueOnce({ logs: [{ id: 'filtered' }] })
    .mockResolvedValueOnce({})
  await vi.advanceTimersByTimeAsync(50)
  expect(logs.map((row) => row.id)).toEqual(['filtered'])
  listener?.({ type: 'new_log', payload: { id: 'queued' } })
  const oldList = pending(),
    first = loadLogs()
  const oldDetail = pending(),
    second = selectLog('old')
  stop()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(listener).toBeUndefined()
  oldList.resolve({ logs: [{ id: 'obsolete' }] })
  oldDetail.resolve({ id: 'obsolete' })
  await Promise.all([first, second])
  const calls = vi.mocked(api.get).mock.calls.length
  await vi.advanceTimersByTimeAsync(50)
  expect(api.get).toHaveBeenCalledTimes(calls)
  expect(logs.map((row) => row.id)).toEqual(['filtered'])
  expect(selectedLog.value).toBeNull()
})

it('preserves loaded log on same-ID refresh and clears when switching logs', async () => {
  const first = pending()
  const p1 = selectLog('a')
  first.resolve({ id: 'a', body: 'v1' })
  await p1
  expect(logsDetailState.loaded).toBe(true)

  const refresh = pending()
  const p2 = selectLog('a')
  expect(selectedLog.value?.id).toBe('a')
  expect(logsDetailState.loaded).toBe(true)
  refresh.resolve({ id: 'a', body: 'v2' })
  await p2
  expect(selectedLog.value?.body).toBe('v2')

  const other = pending()
  const p3 = selectLog('b')
  expect(selectedLog.value).toBeNull()
  expect(logsDetailState.loaded).toBe(false)
  other.resolve({ id: 'b', body: 'other' })
  await p3
  expect(selectedLog.value?.id).toBe('b')
})
