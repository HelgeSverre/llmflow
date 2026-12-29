import { afterAll, beforeEach, expect, test } from 'bun:test'
import type { SpanContext } from './index'

const received: Record<string, any>[] = []
const collector = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
        if (request.method === 'POST' && new URL(request.url).pathname === '/api/spans')
            received.push((await request.json()) as Record<string, any>)
        return Response.json({})
    },
})
afterAll(() => collector.stop(true))

// Import SDK before setting LLMFLOW_URL to verify lazy env reading too.
delete process.env.LLMFLOW_URL
const sdk = await import('./index')

beforeEach(() => {
    received.length = 0
    process.env.LLMFLOW_URL = collector.url.origin
})

test('trace and nested spans share a trace and link parents', async () => {
    const result = await sdk.trace('workflow', async () => {
        const outer = sdk.getCurrentSpan()!
        const headers = sdk.currentTraceHeaders()
        expect(headers['x-trace-id']).toBe(outer.traceId)
        expect(headers['x-parent-id']).toBe(outer.spanId)
        return sdk.span('retrieval', 'search', async () => {
            const inner = sdk.getCurrentSpan()!
            expect(inner.traceId).toBe(outer.traceId)
            expect(inner.parentId).toBe(outer.spanId)
            return ['doc']
        })
    })
    await sdk.flush()
    expect(result).toEqual(['doc'])
    const [child, root] = received
    expect(root!.span_type).toBe('trace')
    expect(root!.parent_id).toBeNull()
    expect(child!.span_type).toBe('retrieval')
    expect(child!.span_name).toBe('search')
    expect(child!.trace_id).toBe(root!.trace_id)
    expect(child!.parent_id).toBe(root!.id)
    expect(child!.output).toEqual(['doc'])
    expect(sdk.getCurrentSpan()).toBeNull()
    expect(sdk.currentTraceHeaders()).toEqual({})
})

test('nested trace() starts an independent root without inheriting outer parent_id', async () => {
    let outerCtx: SpanContext | null = null
    let innerCtx: SpanContext | null = null
    let sameTraceCtx: SpanContext | null = null

    await sdk.trace('outer', async () => {
        outerCtx = sdk.getCurrentSpan()
        await sdk.trace('inner', () => {
            innerCtx = sdk.getCurrentSpan()
        })
        await sdk.span({ type: 'tool', name: 'same-trace', traceId: outerCtx!.traceId }, () => {
            sameTraceCtx = sdk.getCurrentSpan()
        })
    })
    await sdk.flush()

    expect(innerCtx!.traceId).not.toBe(outerCtx!.traceId)
    expect(innerCtx!.parentId).toBeNull()
    expect(sameTraceCtx!.traceId).toBe(outerCtx!.traceId)
    expect(sameTraceCtx!.parentId).toBe(outerCtx!.spanId)

    const innerSent = received.find((s) => s.span_name === 'inner')
    expect(innerSent!.parent_id).toBeNull()
    expect(innerSent!.trace_id).toBe(innerCtx!.traceId)
})

test('LLMFLOW_URL is read lazily and trailing slashes are stripped', async () => {
    const receivedSecond: Record<string, any>[] = []
    const secondCollector = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
            if (request.method === 'POST' && new URL(request.url).pathname === '/api/spans')
                receivedSecond.push((await request.json()) as Record<string, any>)
            return Response.json({})
        },
    })
    try {
        process.env.LLMFLOW_URL = `${secondCollector.url.origin}///`
        await sdk.span('custom', 'lazy-url', () => 'ok')
        await sdk.flush()
        expect(receivedSecond).toHaveLength(1)
        expect(receivedSecond[0]!.span_name).toBe('lazy-url')
        expect(received).toHaveLength(0)
    } finally {
        secondCollector.stop(true)
    }
})

test('span options are sent, primitive outputs are wrapped, and undefined maps to null', async () => {
    await sdk.span(
        {
            type: 'tool',
            name: 'lookup',
            input: { q: 1 },
            attributes: { db: 'x' },
            tags: ['t'],
            serviceName: 'svc',
        },
        () => 42,
    )
    await sdk.span('tool', 'void-fn', () => undefined)
    await sdk.flush()

    const [lookup, voidSpan] = received
    expect(lookup).toMatchObject({
        span_type: 'tool',
        span_name: 'lookup',
        input: { q: 1 },
        attributes: { db: 'x' },
        tags: ['t'],
        service_name: 'svc',
        output: { result: 42 },
        status: 200,
        error: null,
    })
    expect(voidSpan!.output).toBeNull()
})

test('circular references, shared DAG objects and BigInt payloads serialize without dropping spans', async () => {
    const shared = { label: 'reused' }
    const circular: Record<string, unknown> = {
        id: 12345678901234567890n,
        first: shared,
        second: shared,
    }
    circular.self = circular

    await sdk.span(
        {
            type: 'tool',
            name: 'complex-payload',
            input: circular,
            attributes: { big: 99n },
        },
        () => circular,
    )
    await sdk.flush()

    expect(received).toHaveLength(1)
    expect(received[0]!.input).toEqual({
        id: '12345678901234567890',
        first: { label: 'reused' },
        second: { label: 'reused' },
        self: '[Circular]',
    })
    expect(received[0]!.output).toEqual(received[0]!.input)
    expect(received[0]!.attributes).toEqual({ big: '99' })
})

test('a failing span is recorded with status 500 and rethrows', async () => {
    await expect(
        sdk.span('tool', 'broken', async () => {
            throw new Error('nope')
        }),
    ).rejects.toThrow('nope')
    await sdk.flush()
    const [sent] = received
    expect(sent).toMatchObject({ status: 500, error: 'nope' })
})

test('traced works as a standard and as a legacy decorator', async () => {
    const standard = sdk.traced('agent')(
        async function plan(this: { goal: string }, step: number) {
            return `${this.goal}:${step}`
        },
        { kind: 'method', name: 'plan' } as ClassMethodDecoratorContext,
    )
    expect(await standard.call({ goal: 'ship' }, 1)).toBe('ship:1')

    const descriptor: PropertyDescriptor = {
        value: async function (this: { goal: string }) {
            return this.goal
        },
    }
    sdk.traced('chain', 'legacy-name')({}, 'run', descriptor)
    expect(await descriptor.value.call({ goal: 'done' })).toBe('done')

    await sdk.flush()
    expect(received.map((s) => [s.span_type, s.span_name])).toEqual([
        ['agent', 'plan'],
        ['chain', 'legacy-name'],
    ])
})

test('wrapOpenAI merges plain and Headers instances and wraps responses.create', async () => {
    const chatCalls: any[] = []
    const responseCalls: any[] = []
    const client = sdk.wrapOpenAI({
        chat: {
            completions: {
                create: async (body: unknown, options?: { headers?: any }) => {
                    chatCalls.push(options)
                    return body
                },
            },
        },
        responses: {
            create: async (body: unknown, options?: { headers?: any }) => {
                responseCalls.push(options)
                return body
            },
        },
    })

    const originalHeaders = new Headers({ 'x-custom': 'keep-me' })
    await sdk.trace('wrapped', async () => {
        await client.chat.completions.create({}, { headers: { a: '1' } })
        await client.chat.completions.create({}, { headers: originalHeaders })
        await client.responses.create({}, { headers: { b: '2' } })
    })
    await sdk.flush()

    expect(chatCalls[0].headers.a).toBe('1')
    expect(chatCalls[0].headers['x-trace-id']).toMatch(/^[0-9a-f-]{36}$/)

    expect(chatCalls[1].headers).toBeInstanceOf(Headers)
    expect(chatCalls[1].headers.get('x-custom')).toBe('keep-me')
    expect(chatCalls[1].headers.get('x-trace-id')).toMatch(/^[0-9a-f-]{36}$/)
    expect(originalHeaders.get('x-trace-id')).toBeNull()

    expect(responseCalls[0].headers.b).toBe('2')
    expect(responseCalls[0].headers['x-trace-id']).toMatch(/^[0-9a-f-]{36}$/)
})

test('generateId returns a UUID', () => {
    expect(sdk.generateId()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
})
