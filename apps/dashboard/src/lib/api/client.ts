export class ApiError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`API error: ${status}`)
    this.name = 'ApiError'
    this.status = status
  }
}

export const api = {
  async get<T>(url: string, options?: { signal?: AbortSignal }): Promise<T> {
    const res = options?.signal ? await fetch(url, { signal: options.signal }) : await fetch(url)
    if (!res.ok) throw new ApiError(res.status)
    return res.json()
  },
}
