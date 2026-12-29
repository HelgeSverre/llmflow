const SENSITIVE =
    /authorization|cookie|api[-_]?key|(?:^|[-_])auth(?:$|[-_])|(?:token|secret|password|credential)(?:$|[-_])/i
const SENSITIVE_CAMEL = /[a-z](?:Token|Secret|Password|Credential)(?:$|[A-Z0-9_-])/
const REDACTION_ORIGIN = 'http://redaction.invalid'

function isSensitive(key: string): boolean {
    return SENSITIVE.test(key) || SENSITIVE_CAMEL.test(key)
}

type HeaderInput = Headers | Record<string, string> | null | undefined

export function sanitizeHeaders(headers: HeaderInput): Record<string, string> {
    const entries = headers instanceof Headers ? headers.entries() : Object.entries(headers || {})
    return Object.fromEntries(
        Array.from(entries, ([key, value]) => [key, isSensitive(key) ? '[REDACTED]' : value]),
    )
}

export function sanitizePath<T extends string | null | undefined>(value: T): T | string {
    if (!value) return value
    if (value.startsWith('//') || value.startsWith('/\\')) return '[INVALID URL]'
    try {
        const url = new URL(value, REDACTION_ORIGIN)
        if (url.origin !== REDACTION_ORIGIN) return '[INVALID URL]'
        for (const key of new Set(url.searchParams.keys())) {
            if (isSensitive(key) || key.toLowerCase() === 'key')
                url.searchParams.set(key, '[REDACTED]')
        }
        return url.pathname + url.search
    } catch {
        return '[INVALID URL]'
    }
}
