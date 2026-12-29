// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import Harness from './__fixtures__/WaterfallHarness.svelte'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('updates props without remounting or resizing and clamps long-to-empty scroll state', async () => {
  let resize: () => void = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  const component = mount(Harness, { target: document.body })
  flushSync(() =>
    component.update(
      Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        name: `span ${i}`,
        start_time: 0,
        duration_ms: 100,
      })),
    ),
  )
  const axis = document.querySelector('.axis-bar-area')!
  vi.spyOn(axis, 'getBoundingClientRect').mockReturnValue({ width: 320 } as DOMRect)
  const scroll = document.querySelector('.waterfall') as HTMLElement
  Object.defineProperty(scroll, 'clientHeight', { value: 200, configurable: true })
  flushSync(resize)
  expect((document.querySelector('.span-bar') as HTMLElement).style.width).toBe('320px')
  scroll.scrollTop = 2400
  flushSync(() => scroll.dispatchEvent(new Event('scroll')))
  flushSync(() =>
    component.update([{ id: 'next', name: 'new span', start_time: 50, duration_ms: 25 }], 'b'),
  )
  expect(document.querySelector('[role="treeitem"]')?.textContent).toContain('new span')
  expect((document.querySelector('.span-bar') as HTMLElement).style.width).toBe('320px')
  expect(scroll.scrollTop).toBe(0)
  flushSync(() => component.update([], 'b'))
  expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(0)
  expect((document.querySelector('.row-list') as HTMLElement).style.paddingBottom).toBe('0px')
  await unmount(component)
})

it('preserves new selectedId on trace switch and syncs scrollTop on ResizeObserver', async () => {
  let resize: () => void = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  const onSelect = vi.fn()
  const component = mount(Harness, { target: document.body })
  flushSync(() =>
    component.update(
      Array.from({ length: 60 }, (_, i) => ({
        id: `a-${i}`,
        name: `span a-${i}`,
        start_time: i * 10,
        duration_ms: 10,
      })),
      'trace-a',
      'a-0',
      onSelect,
    ),
  )
  const axis = document.querySelector('.axis-bar-area')!
  vi.spyOn(axis, 'getBoundingClientRect').mockReturnValue({ width: 300 } as DOMRect)
  const scroll = document.querySelector('.waterfall') as HTMLElement
  Object.defineProperty(scroll, 'clientHeight', { value: 200, configurable: true })
  flushSync(resize)

  // Simulate scrolling down, then browser resetting scrollTop to 0 when tab hides & unhides
  scroll.scrollTop = 1200
  flushSync(() => scroll.dispatchEvent(new Event('scroll')))
  scroll.scrollTop = 0
  flushSync(resize)
  expect(document.querySelector('[role="treeitem"]')?.textContent).toContain('span a-0')

  // Switching to a new trace with a new selectedId must not call onSelect(null)
  onSelect.mockClear()
  flushSync(() =>
    component.update(
      [{ id: 'b-0', name: 'span b-0', start_time: 0, duration_ms: 20 }],
      'trace-b',
      'b-0',
      onSelect,
    ),
  )
  expect(onSelect).not.toHaveBeenCalled()
  expect(document.querySelector('[role="treeitem"]')?.getAttribute('aria-selected')).toBe('true')
  await unmount(component)
})
