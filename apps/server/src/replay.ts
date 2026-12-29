import * as db from '@llmflow/db'
import { parseTraceRow } from '@llmflow/db'
import { registry } from '@llmflow/providers'
import { PROVIDER_KEY_VARIABLES, providerApiKey } from '@llmflow/providers/credentials'
import { forwardProxyRequest } from './proxy'

export async function replayTrace(id: string, signal: AbortSignal): Promise<Response> {
    const trace = db.getSpanById(id) as Record<string, unknown> | null
    if (!trace) return Response.json({ error: 'Trace not found' }, { status: 404 })
    const prepared = prepareReplay(trace)
    if ('error' in prepared) return Response.json({ error: prepared.error }, { status: 400 })
    const { url, body, headers } = prepared
    const traceId = crypto.randomUUID().replaceAll('-', '')
    headers.set('x-trace-id', traceId)
    const request = new Request(url.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
    })
    const response = await forwardProxyRequest(request, url)
    // Consume the existing streaming path without retaining a second response body.
    let streamError: string | null = null
    if (response.body) {
        const reader = response.body.getReader()
        try {
            while (!(await reader.read()).done) {}
        } catch (error) {
            streamError = (error as Error).message
        } finally {
            reader.releaseLock()
        }
    }
    const rows = db.getSpansByTraceId(traceId) as { id: string }[]
    if (!rows.length)
        return Response.json(
            {
                error: streamError
                    ? `Replay stream failed: ${streamError}`
                    : 'Replay produced no trace. Check the server log and provider configuration.',
            },
            { status: 502 },
        )
    if (streamError)
        return Response.json(
            { id: rows[0].id, error: `Replay stream failed: ${streamError}` },
            { status: 502 },
        )
    return Response.json({ id: rows[0].id })
}

function prepareReplay(row: Record<string, unknown>) {
    const trace = parseTraceRow(row)
    const path = String(trace.request_path || '')
    const body = trace.request_body as Record<string, unknown> | null
    if (
        trace.request_method !== 'POST' ||
        !path.startsWith('/') ||
        path.startsWith('//') ||
        path.includes('\\') ||
        path.startsWith('/passthrough/')
    ) {
        return {
            error: 'Replay supports captured POST requests through the normalized provider proxy. Passthrough and telemetry-only spans cannot be replayed.',
        }
    }
    if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        !Object.keys(body).length ||
        body._truncated
    ) {
        return {
            error: 'The request body is missing or incomplete. Capture the original request through the proxy again.',
        }
    }
    const url = new URL(path, 'http://localhost')
    if (url.origin !== 'http://localhost') {
        return {
            error: 'The captured request path is invalid and cannot be replayed.',
        }
    }
    if ([...url.searchParams.values()].includes('[REDACTED]')) {
        return {
            error: 'The captured URL contains redacted parameters. Replay this request from the original client with fresh parameters.',
        }
    }
    const stored = trace.request_headers as Record<string, string>
    const headers = new Headers({ 'content-type': 'application/json' })
    for (const name of [
        'x-llmflow-provider',
        'x-azure-resource',
        'x-llmflow-azure-resource',
        'anthropic-version',
        'anthropic-beta',
        'openai-organization',
        'openai-project',
    ]) {
        if (stored[name] && stored[name] !== '[REDACTED]') headers.set(name, stored[name])
    }
    const { provider } = registry.resolve({
        path: url.pathname,
        headers: Object.fromEntries(headers),
    })
    if (provider.name !== 'ollama') {
        const variables = PROVIDER_KEY_VARIABLES[provider.name]
        const key = providerApiKey(provider.name)
        if (!key)
            return {
                error: `Set ${variables?.join(' or ') || 'the provider API key'} in the LLMFlow server environment and restart to replay this request.`,
            }
        headers.set('authorization', `Bearer ${key}`)
    }
    return { url, body, headers }
}
export function replayUnavailableReason(trace: Record<string, unknown>): string | null {
    try {
        const prepared = prepareReplay(trace)
        return 'error' in prepared ? prepared.error! : null
    } catch {
        return 'The captured request is malformed and cannot be replayed.'
    }
}
