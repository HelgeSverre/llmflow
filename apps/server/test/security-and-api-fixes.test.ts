import { afterAll, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { AnthropicProvider, BaseProvider, registry } from '@llmflow/providers'
import { serveStatic } from '../src/static'
import { trustedWebSocketOrigin } from '../src/websocket-origin'
import { childEnv, isolatedEnv, startTestServer, tempDirectory } from './helpers/test-server'

const testServer = await startTestServer({
    proxy: true,
    prefix: 'llmflow-security-fixes-',
})
const { forwardProxyRequest } = await import('../src/proxy')
const { db, dashboard } = testServer
const proxyUrl = testServer.proxyUrl!

let upstreamMode = 'ok'
let receivedContentType = ''
let receivedRawBody = ''
let receivedMethod = ''

const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
        receivedMethod = req.method
        receivedContentType = req.headers.get('content-type') || ''
        receivedRawBody = await req.text()
        if (upstreamMode === 'slow') {
            await Bun.sleep(5000)
            return Response.json({ model: 'fixture' })
        }
        if (upstreamMode === 'broken-stream') {
            return new Response('data: {malformed-json-mid-stream\n\n', {
                headers: { 'content-type': 'text/event-stream' },
            })
        }
        return Response.json({
            model: 'fixture-model',
            usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        })
    },
})

class LocalMockProvider extends BaseProvider {
    override name = 'local-mock'
    override hostname = '127.0.0.1'
    override port = upstream.port!
    override protocol = 'http' as const
}

class LocalAnthropicProvider extends AnthropicProvider {
    override getTarget(req: { path: string }) {
        return { hostname: '127.0.0.1', port: upstream.port!, protocol: 'http', path: req.path }
    }
}

const localProvider = new LocalMockProvider()
registry.register('local-mock', localProvider)
registry.register('local-anthropic', new LocalAnthropicProvider())

afterAll(async () => {
    upstream.stop(true)
    await testServer.stop()
})

test('proxy rejects SSRF protocol-relative paths, backslashes and invalid Azure resources with 400', async () => {
    const cases: Array<{ path: string; headers?: Record<string, string> }> = [
        { path: '/anthropic//evil.example/v1/chat/completions' },
        { path: '/passthrough/openai//evil.example/v1/chat/completions' },
        { path: '/azure/v1/chat/completions', headers: { 'x-azure-resource': 'evil.com#' } },
        { path: '/azure/v1/chat/completions', headers: { 'x-azure-resource': '../evil' } },
    ]
    for (const entry of cases) {
        const response = await fetch(proxyUrl + entry.path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...entry.headers },
            body: JSON.stringify({ model: 'gpt-4o-mini', messages: [] }),
        })
        expect(response.status).toBe(400)
        const json = (await response.json()) as { error?: string }
        expect(json.error).toBeTruthy()
    }

    // Direct calls with leading // or backslash path injection.
    for (const badPathname of [
        '/passthrough/openai//evil.example',
        '/passthrough/openai/\\evil.example',
    ]) {
        const req = new Request('http://127.0.0.1/passthrough/openai/x', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
        })
        const res = await forwardProxyRequest(req, { pathname: badPathname, search: '' } as URL, {
            provider: localProvider,
            prefix: '/passthrough/openai',
        })
        expect(res.status).toBe(400)
    }
    const directProtoRel = new Request('http://127.0.0.1/v1', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
    })
    const directRes = await forwardProxyRequest(directProtoRel, {
        pathname: '//evil.example/v1',
        search: '',
    } as URL)
    expect(directRes.status).toBe(400)
})

test('serveStatic blocks path traversal and returns 404 for directories instead of EISDIR', () => {
    for (const bad of [
        '/../package.json',
        '/../../package.json',
        '/%2e%2e/package.json',
        '../package.json',
        '/%00',
        '/assets',
    ]) {
        const res = serveStatic(bad)
        expect(res.status).toBe(404)
    }
})

test('numeric query parameters reject NaN, Infinity and out-of-range values with 400 and clamp high values', async () => {
    const badQueries = [
        '/api/spans?limit=abc',
        '/api/spans?limit=-1',
        '/api/spans?limit=0',
        '/api/spans?offset=-5',
        '/api/spans?offset=NaN',
        '/api/spans?date_from=NaN',
        '/api/spans?date_to=Infinity',
        '/api/logs?limit=bad',
        '/api/logs?severity_min=NaN',
        '/api/metrics?limit=-1',
        '/api/metrics?offset=1.5',
        '/api/sessions?limit=0',
        '/api/sessions?offset=-1',
        '/api/timeline?limit=-1',
        '/api/timeline?date_from=Infinity',
        '/api/models?date_from=abc',
        '/api/models?date_to=NaN',
        '/api/analytics?days=Infinity',
        '/api/analytics?days=-1',
        '/api/analytics?days=abc',
    ]
    for (const route of badQueries) {
        const res = await fetch(new URL(route, dashboard.url))
        expect(res.status).toBe(400)
        const body = (await res.json()) as { error?: string }
        expect(body.error).toBeTruthy()
    }

    const clampedAnalytics = await fetch(new URL('/api/analytics?days=999999', dashboard.url))
    expect(clampedAnalytics.status).toBe(200)
    const analytics = (await clampedAnalytics.json()) as { days: number }
    expect(analytics.days).toBe(3650)

    const clampedSpans = await fetch(new URL('/api/spans?limit=999999', dashboard.url))
    expect(clampedSpans.status).toBe(200)
})

test('GET /api/models without date_to includes spans with slightly future timestamps', async () => {
    db.insertSpan({
        id: 'future-skew-span',
        timestamp: Date.now() + 60_000,
        model: 'future-skew-model',
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        span_type: 'llm',
    })
    const res = await fetch(new URL('/api/models', dashboard.url))
    expect(res.status).toBe(200)
    const models = (await res.json()) as Array<{ model: string }>
    expect(models.some((m) => m.model === 'future-skew-model')).toBe(true)
})

test('POST /api/spans validates body size/shape, handles duplicates with 409, and computes cost', async () => {
    // Oversized body > 4 MiB -> 413
    const huge = await fetch(new URL('/api/spans', dashboard.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'x'.repeat(4 * 1024 * 1024 + 16),
    })
    expect(huge.status).toBe(413)

    // Invalid JSON -> 400
    const badJson = await fetch(new URL('/api/spans', dashboard.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not-json',
    })
    expect(badJson.status).toBe(400)

    // Non-plain-object JSON -> 400
    for (const payload of ['[]', '"string"', 'null', '42']) {
        const res = await fetch(new URL('/api/spans', dashboard.url), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: payload,
        })
        expect(res.status).toBe(400)
    }

    // Auto-calculate estimated_cost when omitted
    const priced = await fetch(new URL('/api/spans', dashboard.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            id: 'auto-cost-span',
            model: 'gpt-4o-mini',
            prompt_tokens: 1000,
            completion_tokens: 500,
        }),
    })
    expect(priced.status).toBe(201)
    const stored = db.getSpanById('auto-cost-span') as { estimated_cost: number }
    expect(stored.estimated_cost).toBeGreaterThan(0)

    // Duplicate ID -> 409
    const duplicate = await fetch(new URL('/api/spans', dashboard.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'auto-cost-span' }),
    })
    expect(duplicate.status).toBe(409)

    // Explicit estimated_cost: 0 is preserved
    const explicitZero = await fetch(new URL('/api/spans', dashboard.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            id: 'zero-cost-span',
            model: 'gpt-4o-mini',
            prompt_tokens: 1000,
            completion_tokens: 500,
            estimated_cost: 0,
        }),
    })
    expect(explicitZero.status).toBe(201)
    expect((db.getSpanById('zero-cost-span') as { estimated_cost: number }).estimated_cost).toBe(0)
})

test('GET /api/spans/:id/tree breaks parent_id cycles instead of failing with cyclic JSON 500', async () => {
    // Self-loop
    db.insertSpan({
        id: 'self-loop',
        trace_id: 'self-loop-trace',
        parent_id: 'self-loop',
        timestamp: 1000,
        duration_ms: 10,
    })
    const selfRes = await fetch(new URL('/api/spans/self-loop/tree', dashboard.url))
    expect(selfRes.status).toBe(200)
    const selfBody = (await selfRes.json()) as { spans: Array<{ id: string }> }
    expect(selfBody.spans).toHaveLength(1)
    expect(selfBody.spans[0]!.id).toBe('self-loop')

    // 2-node mutual cycle
    db.insertSpan({
        id: 'cycle-a',
        trace_id: 'mutual-cycle-trace',
        parent_id: 'cycle-b',
        timestamp: 1000,
        duration_ms: 10,
    })
    db.insertSpan({
        id: 'cycle-b',
        trace_id: 'mutual-cycle-trace',
        parent_id: 'cycle-a',
        timestamp: 1005,
        duration_ms: 10,
    })
    const mutualRes = await fetch(new URL('/api/spans/cycle-a/tree', dashboard.url))
    expect(mutualRes.status).toBe(200)
    const mutualBody = (await mutualRes.json()) as {
        trace: { span_count: number }
        spans: Array<{ id: string; children: Array<{ id: string }> }>
    }
    expect(mutualBody.trace.span_count).toBe(2)
    expect(mutualBody.spans).toHaveLength(1)
    expect(mutualBody.spans[0]!.children).toHaveLength(1)
})

test('proxy enforces 16 MiB body cap, handles empty bodies, forwards raw non-JSON passthrough, and distinguishes client abort from timeout', async () => {
    // > 16 MiB -> 413
    const oversized = await fetch(proxyUrl + '/local-mock/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'a'.repeat(16 * 1024 * 1024 + 16),
    })
    expect(oversized.status).toBe(413)

    // Empty DELETE / POST body succeeds without 400
    upstreamMode = 'ok'
    const emptyDelete = await fetch(proxyUrl + '/local-mock/v1/files/file-1', {
        method: 'DELETE',
    })
    expect(emptyDelete.status).toBe(200)
    expect(receivedMethod).toBe('DELETE')
    expect(receivedRawBody).toBe('')

    // Passthrough forwards raw non-JSON bytes & content-type untouched
    const multipartPayload =
        '--boundary\r\nContent-Disposition: form-data; name="a"\r\n\r\nhi\r\n--boundary--'
    const rawReq = new Request('http://127.0.0.1/passthrough/local/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' },
        body: multipartPayload,
    })
    const rawRes = await forwardProxyRequest(rawReq, new URL(rawReq.url), {
        provider: localProvider,
        prefix: '/passthrough/local',
    })
    expect(rawRes.status).toBe(200)
    expect(receivedContentType).toBe('multipart/form-data; boundary=boundary')
    expect(receivedRawBody).toBe(multipartPayload)

    // Client abort returns 499 (NOT 504 timeout)
    upstreamMode = 'slow'
    const ac = new AbortController()
    ac.abort(new Error('client gone'))
    const abortedReq = new Request('http://127.0.0.1/local-mock/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': 'client-abort-trace' },
        body: JSON.stringify({ model: 'fixture' }),
        signal: ac.signal,
    })
    const abortedRes = await forwardProxyRequest(abortedReq, new URL(abortedReq.url))
    expect(abortedRes.status).toBe(499)
    upstreamMode = 'ok'
})

test('replay rejects protocol-relative paths and returns structured 502 on mid-stream error', async () => {
    db.insertSpan({
        id: 'replay-ssrf',
        timestamp: Date.now(),
        request_method: 'POST',
        request_path: '//evil.example/v1/chat/completions',
        request_body: { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] },
    })
    const ssrfReplay = await fetch(new URL('/api/spans/replay-ssrf/replay', dashboard.url), {
        method: 'POST',
    })
    expect(ssrfReplay.status).toBe(400)

    // Mid-stream error during replay returns structured 502 JSON rather than crashing
    const oldKey = process.env.ANTHROPIC_API_KEY
    upstreamMode = 'broken-stream'
    process.env.ANTHROPIC_API_KEY = 'replay-test-key'
    db.insertSpan({
        id: 'replay-mid-stream',
        timestamp: Date.now(),
        request_method: 'POST',
        request_path: '/local-anthropic/v1/chat/completions',
        request_body: {
            model: 'claude-3-haiku',
            stream: true,
            messages: [{ role: 'user', content: 'hi' }],
        },
    })
    try {
        const res = await fetch(new URL('/api/spans/replay-mid-stream/replay', dashboard.url), {
            method: 'POST',
        })
        expect(res.status).toBe(502)
        const json = (await res.json()) as { id?: string; error?: string }
        expect(json.error).toContain('Replay stream failed')
        expect(json.id).toBeTruthy()
    } finally {
        upstreamMode = 'ok'
        if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
        else process.env.ANTHROPIC_API_KEY = oldKey
    }
})

test('trustedWebSocketOrigin normalizes default port 80', () => {
    for (const origin of ['http://localhost', 'http://127.0.0.1', 'http://[::1]']) {
        const req = new Request('http://127.0.0.1/ws', { headers: { origin } })
        expect(trustedWebSocketOrigin(req, '127.0.0.1', 80)).toBe(true)
    }
    const wrong = new Request('http://127.0.0.1/ws', {
        headers: { origin: 'http://evil.example' },
    })
    expect(trustedWebSocketOrigin(wrong, '127.0.0.1', 80)).toBe(false)
})

test('live WebSocket emits a trailing stats_update after a burst of spans', async () => {
    const socket = new WebSocket(dashboard.url.origin.replace(/^http/, 'ws') + '/ws', {
        headers: { Origin: dashboard.url.origin },
    } as any)
    const statsUpdates: number[] = []
    await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true })
        socket.addEventListener('error', () => reject(new Error('ws failed')), { once: true })
    })
    socket.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data)) as {
            type: string
            payload?: { request_count?: number }
        }
        if (msg.type === 'stats_update' && typeof msg.payload?.request_count === 'number')
            statsUpdates.push(msg.payload.request_count)
    })
    try {
        const baseline = db.getSpanCount()
        for (let i = 0; i < 4; i++) {
            db.insertSpan({
                id: `burst-span-${i}`,
                timestamp: Date.now(),
                span_name: `burst-${i}`,
            })
        }
        const expected = baseline + 4
        const deadline = Date.now() + 2500
        while (statsUpdates.at(-1) !== expected && Date.now() < deadline) await Bun.sleep(50)
        expect(statsUpdates.at(-1)).toBe(expected)
    } finally {
        socket.close()
    }
})

test('server ignores duplicate SIGINT within 500ms so OTLP export still flushes cleanly', async () => {
    let payload: unknown = null
    const collector = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        async fetch(request) {
            await Bun.sleep(150)
            payload = await request.json()
            return Response.json({})
        },
    })
    const dir = tempDirectory('llmflow-dup-sigint-')
    const child = Bun.spawn([process.execPath, path.resolve(import.meta.dir, '../src/server.ts')], {
        env: childEnv(
            isolatedEnv(dir, {
                OTLP_EXPORT_ENABLED: undefined,
                OTLP_EXPORT_FLUSH_INTERVAL_MS: '60000',
                OTLP_EXPORT_TRACES_ENDPOINT: new URL('/v1/traces', collector.url).href,
            }),
        ),
        stdout: 'pipe',
        stderr: 'pipe',
    })
    let output = ''
    const reader = (async () => {
        for await (const chunk of child.stdout) output += new TextDecoder().decode(chunk)
    })()
    try {
        const deadline = Date.now() + 5000
        while (!output.match(/Dashboard: (http:\/\/[^\s]+)/) && Date.now() < deadline)
            await Bun.sleep(20)
        const serverUrl = output.match(/Dashboard: (http:\/\/[^\s]+)/)?.[1]
        expect(serverUrl).toBeTruthy()
        await fetch(new URL('/api/spans', serverUrl), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: 'dup-sigint-span', span_name: 'flushed-on-dup-sigint' }),
        })
        // Send two SIGINTs back-to-back (simulating TTY process group + wrapper forwarding).
        child.kill('SIGINT')
        await Bun.sleep(20)
        child.kill('SIGINT')
        expect(await child.exited).toBe(0)
        expect(JSON.stringify(payload)).toContain('flushed-on-dup-sigint')
    } finally {
        child.kill('SIGKILL')
        await child.exited
        await reader
        collector.stop(true)
        rmSync(dir, { recursive: true, force: true })
    }
}, 10000)

test('llmflow CLI preserves non-zero exit codes', () => {
    const cli = path.resolve(import.meta.dir, '../bin/llmflow.js')
    const unknown = Bun.spawnSync(['node', cli, '--not-a-flag'])
    expect(unknown.exitCode).toBe(2)
})
