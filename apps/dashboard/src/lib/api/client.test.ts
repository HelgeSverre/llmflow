import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from './client'

afterEach(() => vi.unstubAllGlobals())

it('returns the parsed JSON body of a successful response', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ ok: 1 }))
  vi.stubGlobal('fetch', fetch)
  await expect(api.get('/api/stats')).resolves.toEqual({ ok: 1 })
  expect(fetch).toHaveBeenCalledWith('/api/stats')
})

it('forwards AbortSignal when provided', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ ok: 1 }))
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  await expect(api.get('/api/stats', { signal: controller.signal })).resolves.toEqual({ ok: 1 })
  expect(fetch).toHaveBeenCalledWith('/api/stats', { signal: controller.signal })
})

it('throws ApiError with the status code for a non-OK response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 503 })))
  try {
    await api.get('/api/stats')
    expect.unreachable()
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(503)
    expect((err as ApiError).message).toBe('API error: 503')
  }
})

it('propagates network errors', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  await expect(api.get('/api/stats')).rejects.toThrow('Failed to fetch')
})
