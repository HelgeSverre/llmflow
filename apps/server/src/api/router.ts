export type Handler = (req: Request, url: URL, params: string[]) => Response | Promise<Response>

/** [method, exact path or pattern whose groups become params, handler] */
export type Route = [method: string, path: string | RegExp, handler: Handler]

function decode(value: string) {
    try {
        return decodeURIComponent(value)
    } catch {
        return value
    }
}

/** The first route whose method and path match, with its decoded path params. */
export function match(routes: Route[], method: string, pathname: string) {
    for (const [routeMethod, path, handler] of routes) {
        if (routeMethod !== method) continue
        if (typeof path === 'string') {
            if (path === pathname) return { handler, params: [] }
            continue
        }
        const found = pathname.match(path)
        if (found) return { handler, params: found.slice(1).map(decode) }
    }
    return null
}

export const MAX_LIMIT = 10000
export const MAX_DAYS = 3650

export const badRequest = (error: string) => Response.json({ error }, { status: 400 })

export function parseNumberParam(
    url: URL,
    key: string,
): { ok: true; value: number | undefined } | { ok: false; response: Response } {
    const raw = url.searchParams.get(key)
    if (raw === null || raw === '') return { ok: true, value: undefined }
    const value = Number(raw)
    if (!Number.isFinite(value))
        return { ok: false, response: badRequest(`Invalid numeric parameter: ${key}`) }
    return { ok: true, value }
}

export function parseIntParam(
    url: URL,
    key: string,
    options: { defaultValue: number; min: number; max?: number },
): { ok: true; value: number } | { ok: false; response: Response } {
    const parsed = parseNumberParam(url, key)
    if (!parsed.ok) return parsed
    if (parsed.value === undefined) return { ok: true, value: options.defaultValue }
    if (!Number.isInteger(parsed.value))
        return { ok: false, response: badRequest(`Invalid integer parameter: ${key}`) }
    if (parsed.value < options.min)
        return { ok: false, response: badRequest(`Parameter ${key} must be >= ${options.min}`) }
    const value = options.max !== undefined ? Math.min(parsed.value, options.max) : parsed.value
    return { ok: true, value }
}

/** Copies the listed query parameters that are present and non-empty. */
export function queryFilters<T>(
    url: URL,
    spec: Record<string, 'text' | 'number'>,
): { ok: true; value: T } | { ok: false; response: Response } {
    const filters: Record<string, string | number> = {}
    for (const [key, kind] of Object.entries(spec)) {
        const value = url.searchParams.get(key)
        if (!value) continue
        if (kind === 'number') {
            const parsed = Number(value)
            if (!Number.isFinite(parsed))
                return { ok: false, response: badRequest(`Invalid numeric parameter: ${key}`) }
            filters[key] = parsed
        } else {
            filters[key] = value
        }
    }
    return { ok: true, value: filters as T }
}

export function page(
    url: URL,
    defaultLimit = 50,
): { ok: true; limit: number; offset: number } | { ok: false; response: Response } {
    const limit = parseIntParam(url, 'limit', {
        defaultValue: defaultLimit,
        min: 1,
        max: MAX_LIMIT,
    })
    if (!limit.ok) return limit
    const offset = parseIntParam(url, 'offset', { defaultValue: 0, min: 0 })
    if (!offset.ok) return offset
    return { ok: true, limit: limit.value, offset: offset.value }
}

export const notFound = (what: string) =>
    Response.json({ error: `${what} not found` }, { status: 404 })
