import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('$lib/api/client', () => ({ api: { get: vi.fn() } }))
vi.mock('./websocket.svelte', () => ({ onMessage: vi.fn() }))

import { api } from '$lib/api/client'
import { onMessage } from './websocket.svelte'
import { tabState } from './tabs.svelte'
import {
  clearSelection,
  initTimelineSync,
  loadTimeline,
  selectedItemData,
  selectTimelineItem,
  timelineItems,
} from './timeline.svelte'

afterEach(() => vi.useRealTimers())

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  clearSelection()
  timelineItems.length = 0
  tabState.current = 'timeline'
})

it('coalesces new_trace, new_span, and new_log WS events into a single reload and cleans up on teardown', async () => {
  vi.useFakeTimers()
  let listener: Parameters<typeof onMessage>[0] | undefined
  const unsubscribe = vi.fn(() => {
    listener = undefined
  })
  vi.mocked(onMessage).mockImplementation((cb) => {
    listener = cb
    return unsubscribe
  })

  const stop = initTimelineSync()
  vi.mocked(api.get).mockResolvedValue([{ id: '1', type: 'trace', timestamp: 1, title: 'a' }])

  listener?.({ type: 'new_trace', payload: {} })
  listener?.({ type: 'new_span', payload: {} })
  listener?.({ type: 'new_log', payload: {} })
  await vi.advanceTimersByTimeAsync(50)
  expect(api.get).toHaveBeenCalledTimes(1)
  expect(timelineItems.map((i) => i.id)).toEqual(['1'])

  // Pending list and selection requests are invalidated on teardown
  let resolveList!: (v: unknown) => void
  let resolveDetail!: (v: unknown) => void
  vi.mocked(api.get)
    .mockReturnValueOnce(new Promise((r) => (resolveList = r)))
    .mockReturnValueOnce(new Promise((r) => (resolveDetail = r)))
  const listPromise = loadTimeline()
  const detailPromise = selectTimelineItem({ id: 'x', type: 'log', timestamp: 2, title: 'log' })
  listener?.({ type: 'new_span', payload: {} })
  stop()
  expect(unsubscribe).toHaveBeenCalledOnce()

  resolveList([{ id: 'stale', type: 'trace', timestamp: 3, title: 'stale' }])
  resolveDetail({ id: 'x', timestamp: 2, severity_text: 'INFO' })
  await Promise.all([listPromise, detailPromise])
  await vi.advanceTimersByTimeAsync(100)
  expect(timelineItems.map((i) => i.id)).toEqual(['1'])
  expect(selectedItemData.value).toBeNull()
})
