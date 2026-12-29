import { afterAll, expect, test } from 'bun:test'
import type { Log, Metric, Span } from '@llmflow/db'

// export.ts imports isFailedSpan from @llmflow/db, so isolate DB_PATH in memory.
process.env.DB_PATH = ':memory:'
delete process.env.LLMFLOW_OTLP_LEGACY_ATTRS
const db = await import('@llmflow/db')
const {
    traceToOtlpSpan,
    logToOtlpRecord,
    metricToOtlpMetric,
    buildTracesPayload,
    buildLogsPayload,
    buildMetricsPayload,
    encodePayload,
    getConfig,
    initExportHooks,
    flushAll,
} = await import('./export')
const { fixedWidthId } = await import('./ids')
const { messageType } = await import('./transport')

afterAll(() => db.close())

const trace = (fields: Partial<Span>): Span => ({
    id: 'test',
    timestamp: 1700000000000,
    ...fields,
})
const logEntry = (fields: Partial<Log>): Log => ({ id: 'log', timestamp: 1700000000000, ...fields })
const metric = (fields: Partial<Metric>): Metric => ({
    id: 'metric',
    timestamp: 1700000000000,
    name: 'm',
    ...fields,
})
const attributeMap = (attributes: { key: string; value?: Record<string, unknown> }[]) =>
    Object.fromEntries(attributes.map(({ key, value }) => [key, value ?? {}]))

test('traceToOtlpSpan converts basic trace', () => {
    const span = traceToOtlpSpan(
        trace({
            id: 'abc123',
            trace_id: 'trace-abc-123',
            duration_ms: 1500,
            provider: 'openai',
            model: 'gpt-4o-mini',
            prompt_tokens: 100,
            completion_tokens: 200,
            total_tokens: 300,
            estimated_cost: 0.05,
            status: 200,
            span_type: 'llm',
            span_name: 'chat.completions',
        }),
    )
    expect(span.traceId).toBeTruthy()
    expect(span.spanId).toBeTruthy()
    expect(span.name).toBe('chat.completions')
    expect(span.kind).toBe(3)
    expect(span.startTimeUnixNano).toBe('1700000000000000000')
    expect(span.endTimeUnixNano).toBe('1700000001500000000')
    expect(span.attributes.length).toBeGreaterThan(0)
})

test('traceToOtlpSpan normalizes IDs to 32 and 16 hex chars and hashes non-hex IDs deterministically', () => {
    const short = traceToOtlpSpan(trace({ id: 'short-id', trace_id: 'abc' }))
    expect(short.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(short.spanId).toMatch(/^[0-9a-f]{16}$/)
    expect(short.traceId).toBe('00000000000000000000000000000abc')
    const uuid = traceToOtlpSpan(
        trace({
            id: 'abc12345-6789-0abc-def1-234567890abc',
            trace_id: 'trace123-4567-89ab-cdef-0123456789ab',
        }),
    )
    expect(uuid.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(uuid.spanId).toMatch(/^[0-9a-f]{16}$/)

    // Non-hex custom SDK IDs hash deterministically and survive protobuf encoding intact.
    const a1 = fixedWidthId('my-trace-1', 32)
    const a2 = fixedWidthId('my-trace-1', 32)
    const b = fixedWidthId('my-trace-2', 32)
    expect(a1).toBe(a2)
    expect(a1).not.toBe(b)
    expect(a1).toMatch(/^[0-9a-f]{32}$/)

    const payload = buildTracesPayload([trace({ id: 'my-span-1', trace_id: 'my-trace-1' })])
    const { body } = encodePayload('traces', payload, 'http/protobuf')
    const type = messageType('trace', 'Request')
    const decoded = type.toObject(type.decode(body as Buffer), { bytes: String }) as any
    const protoSpan = decoded.resourceSpans[0].scopeSpans[0].spans[0]
    expect(Buffer.from(protoSpan.traceId, 'base64').toString('hex')).toBe(a1)
    expect(Buffer.from(protoSpan.spanId, 'base64').toString('hex')).toBe(
        fixedWidthId('my-span-1', 16),
    )
})

test('traceToOtlpSpan handles fractional timestamps and marks error-message spans as failed', () => {
    const withFraction = traceToOtlpSpan(trace({ timestamp: 1700000000000.6, duration_ms: 1.4 }))
    expect(withFraction.startTimeUnixNano).toBe('1700000000001000000')
    expect(withFraction.status.code).toBe(1)

    const errorWith200 = traceToOtlpSpan(trace({ status: 200, error: 'upstream reset' }))
    expect(errorWith200.status).toEqual({ code: 2, message: 'upstream reset' })

    const errorWithNullStatus = traceToOtlpSpan(trace({ status: null, error: 'boom' }))
    expect(errorWithNullStatus.status).toEqual({ code: 2, message: 'boom' })
})

test('traceToOtlpSpan emits current gen_ai attribute names by default and reads legacy flag lazily', () => {
    const attrs = attributeMap(
        traceToOtlpSpan(
            trace({
                provider: 'anthropic',
                model: 'claude-3-haiku',
                prompt_tokens: 50,
                completion_tokens: 100,
                total_tokens: 150,
            }),
        ).attributes,
    )
    expect(attrs['gen_ai.provider.name']!.stringValue).toBe('anthropic')
    expect(attrs['gen_ai.operation.name']!.stringValue).toBe('chat')
    expect(attrs['gen_ai.request.model']!.stringValue).toBe('claude-3-haiku')
    expect(attrs['gen_ai.usage.input_tokens']!.intValue).toBe('50')
    expect(attrs['gen_ai.usage.output_tokens']!.intValue).toBe('100')
    expect(attrs['gen_ai.system']).toBeUndefined()
    expect(attrs['gen_ai.usage.prompt_tokens']).toBeUndefined()

    process.env.LLMFLOW_OTLP_LEGACY_ATTRS = '1'
    try {
        const legacyAttrs = attributeMap(
            traceToOtlpSpan(
                trace({
                    provider: 'anthropic',
                    prompt_tokens: 50,
                    completion_tokens: 100,
                }),
            ).attributes,
        )
        expect(legacyAttrs['gen_ai.system']!.stringValue).toBe('anthropic')
        expect(legacyAttrs['gen_ai.usage.prompt_tokens']!.intValue).toBe('50')
        expect(legacyAttrs['gen_ai.usage.completion_tokens']!.intValue).toBe('100')
    } finally {
        delete process.env.LLMFLOW_OTLP_LEGACY_ATTRS
    }
})

test('traceToOtlpSpan forwards session, conversation, agent and the span attributes', () => {
    const span = traceToOtlpSpan(
        trace({
            session_id: 'sess-1',
            conversation_id: 'conv-1',
            agent_name: 'planner',
            provider: 'openai',
            attributes: {
                'gen_ai.provider.name': 'shadowed',
                'user.id': 'u-7',
                'gen_ai.usage.cache_read.input_tokens': 12,
                retries: 1.5,
                empty: null,
                _spanName: 'internal',
                otel_span_kind: 1,
            },
        }),
    )
    const attrs = attributeMap(span.attributes)
    expect(attrs['session.id']!.stringValue).toBe('sess-1')
    expect(attrs['gen_ai.conversation.id']!.stringValue).toBe('conv-1')
    expect(attrs['gen_ai.agent.name']!.stringValue).toBe('planner')
    expect(attrs['user.id']!.stringValue).toBe('u-7')
    expect(attrs['gen_ai.usage.cache_read.input_tokens']!.intValue).toBe('12')
    expect(attrs['retries']!.doubleValue).toBe(1.5)
    // Stored columns win over same-named attributes; internal keys and nulls are dropped.
    expect(attrs['gen_ai.provider.name']!.stringValue).toBe('openai')
    expect(span.attributes.filter(({ key }) => key === 'gen_ai.provider.name')).toHaveLength(1)
    expect(attrs['_spanName']).toBeUndefined()
    expect(attrs['otel_span_kind']).toBeUndefined()
    expect(attrs['empty']).toBeUndefined()
    // The original span kind survives (1 = INTERNAL).
    expect(span.kind).toBe(1)
})

test('logToOtlpRecord converts basic log and deduplicates event.name', () => {
    const record = logToOtlpRecord(
        logEntry({
            severity_number: 9,
            severity_text: 'INFO',
            body: 'Test log message',
            event_name: 'test.event',
            trace_id: 'trace-123',
            span_id: 'span-456',
            attributes: { 'event.name': 'test.event', extra: 'ok' },
        }),
    )
    expect(record.timeUnixNano).toBe('1700000000000000000')
    expect(record.severityNumber).toBe(9)
    expect(record.severityText).toBe('INFO')
    expect(record.body?.stringValue).toBe('Test log message')
    expect(record.attributes.filter((a) => a.key === 'event.name')).toHaveLength(1)
    expect(attributeMap(record.attributes).extra!.stringValue).toBe('ok')
})

test('logToOtlpRecord exports attributes with integer, double and boolean types', () => {
    const attrs = attributeMap(
        logToOtlpRecord(
            logEntry({
                event_name: 'claude_code.prompt',
                attributes: { model: 'claude-3-haiku', tokens: 150, ratio: 0.5, cached: true },
            }),
        ).attributes,
    )
    expect(attrs['event.name']!.stringValue).toBe('claude_code.prompt')
    expect(attrs['model']!.stringValue).toBe('claude-3-haiku')
    expect(attrs['tokens']!.intValue).toBe('150')
    expect(attrs['ratio']!.doubleValue).toBe(0.5)
    expect(attrs['cached']!.boolValue).toBe(true)
})

test('metricToOtlpMetric converts gauge, sum and histogram metrics without invalid fields on histogram', () => {
    const gauge = metricToOtlpMetric(
        metric({
            name: 'llm.latency',
            metric_type: 'gauge',
            value_double: 1.5,
            description: 'LLM request latency',
            unit: 's',
        }),
    )
    expect(gauge.name).toBe('llm.latency')
    expect(gauge.description).toBe('LLM request latency')
    expect(gauge.unit).toBe('s')
    expect(gauge.gauge!.dataPoints[0]!.asDouble).toBe(1.5)

    const sum = metricToOtlpMetric(metric({ metric_type: 'sum', value_int: 42 }))
    expect(sum.sum!.dataPoints[0]!.asInt).toBe('42')
    expect(sum.sum!.isMonotonic).toBe(true)

    const histogram = metricToOtlpMetric(
        metric({
            metric_type: 'histogram',
            value_int: 100,
            value_double: 5000,
            histogram_data: {
                count: 100,
                sum: 5000,
                bucketCounts: [10, 30, 40, 20],
                explicitBounds: [50, 100, 200],
            },
        }),
    )
    const dp = histogram.histogram!.dataPoints[0]!
    expect(dp.count).toBe(100)
    expect(dp.sum).toBe(5000)
    expect('asInt' in dp).toBe(false)
    expect('asDouble' in dp).toBe(false)
})

test('payload builders group records by resource and scope', () => {
    const traces = buildTracesPayload([
        trace({ id: 't1', model: 'gpt-4' }),
        trace({ id: 't2', model: 'claude-3' }),
    ])
    expect(traces.resourceSpans).toHaveLength(1)
    expect(traces.resourceSpans[0]!.resource.attributes).toBeTruthy()
    expect(traces.resourceSpans[0]!.scopeSpans[0]!.spans).toHaveLength(2)

    const logs = buildLogsPayload([
        logEntry({ body: 'Log 1' }),
        logEntry({ body: 'Log 2', service_name: 'other' }),
    ])
    expect(logs.resourceLogs).toHaveLength(2)
    expect(logs.resourceLogs[0]!.scopeLogs[0]!.logRecords).toHaveLength(1)

    const metrics = buildMetricsPayload([
        metric({ name: 'm1', metric_type: 'gauge', value_int: 1 }),
        metric({ name: 'm2', metric_type: 'sum', value_int: 2 }),
    ])
    expect(metrics.resourceMetrics).toHaveLength(1)
    expect(metrics.resourceMetrics[0]!.scopeMetrics[0]!.metrics).toHaveLength(2)
})

test('protobuf encoding keeps IDs, 64-bit timestamps and forwarded attributes', () => {
    const payload = buildTracesPayload([
        trace({
            id: 'b7ad6b7169203331',
            trace_id: '0af7651916cd43dd8448eb211c80319c',
            timestamp: 1750000000123,
            duration_ms: 5,
            session_id: 'sess-9',
        }),
    ])
    const { contentType, body } = encodePayload('traces', payload, 'http/protobuf')
    expect(contentType).toBe('application/x-protobuf')
    const type = messageType('trace', 'Request')
    const decoded = type.toObject(type.decode(body as Buffer), {
        longs: String,
        bytes: String,
    }) as any
    const span = decoded.resourceSpans[0].scopeSpans[0].spans[0]
    expect(Buffer.from(span.traceId, 'base64').toString('hex')).toBe(
        '0af7651916cd43dd8448eb211c80319c',
    )
    expect(Buffer.from(span.spanId, 'base64').toString('hex')).toBe('b7ad6b7169203331')
    expect(span.startTimeUnixNano).toBe('1750000000123000000')
    expect(span.endTimeUnixNano).toBe('1750000000128000000')
    expect(span.attributes.find((a: any) => a.key === 'session.id').value.stringValue).toBe(
        'sess-9',
    )
})

test('JSON encoding is the default wire format', () => {
    const { contentType, body } = encodePayload(
        'logs',
        buildLogsPayload([logEntry({ body: 'x' })]),
        'http/json',
    )
    expect(contentType).toBe('application/json')
    expect(JSON.parse(body as string).resourceLogs).toHaveLength(1)
})

test('getConfig reads OTLP_EXPORT_* lazily', () => {
    const before = getConfig()
    expect(before.protocol).toBe('http/json')
    expect(before.enabled).toBe(false)

    process.env.OTLP_EXPORT_TRACES_ENDPOINT = 'http://127.0.0.1:4318/v1/traces'
    process.env.OTLP_EXPORT_PROTOCOL = 'http/protobuf'
    try {
        const after = getConfig()
        expect(after.enabled).toBe(true)
        expect(after.hasTraces).toBe(true)
        expect(after.protocol).toBe('http/protobuf')
    } finally {
        delete process.env.OTLP_EXPORT_TRACES_ENDPOINT
        delete process.env.OTLP_EXPORT_PROTOCOL
    }
})

test('exporter bounds in-flight concurrency and queue size under a slow collector', async () => {
    let active = 0
    let maxActive = 0
    let exportedCount = 0
    const releases: (() => void)[] = []

    const collector = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
            active++
            maxActive = Math.max(maxActive, active)
            const payload = (await req.json()) as {
                resourceSpans?: { scopeSpans: { spans: unknown[] }[] }[]
            }
            for (const rs of payload.resourceSpans || []) {
                for (const ss of rs.scopeSpans) exportedCount += ss.spans.length
            }
            await new Promise<void>((resolve) => {
                releases.push(resolve)
            })
            active--
            return Response.json({})
        },
    })

    const listeners: ((span: Span) => void)[] = []
    const fakeDb = {
        subscribeSpans(fn: (span: Span) => void) {
            listeners.push(fn)
            return () => {
                const i = listeners.indexOf(fn)
                if (i >= 0) listeners.splice(i, 1)
            }
        },
        subscribeLogs: () => () => {},
        subscribeMetrics: () => () => {},
    }

    process.env.OTLP_EXPORT_TRACES_ENDPOINT = new URL('/v1/traces', collector.url).href
    process.env.OTLP_EXPORT_BATCH_SIZE = '2'
    process.env.OTLP_EXPORT_FLUSH_INTERVAL_MS = '60000'
    const stop = initExportHooks(fakeDb, { maxInFlight: 2, maxQueueSize: 4 })
    try {
        // Push 12 spans: 2 batches (4 spans) go in flight immediately, 4 remain queued, 4 dropped.
        for (let i = 0; i < 12; i++) {
            for (const fn of listeners) fn(trace({ id: `bound-${i}` }))
        }
        for (let attempt = 0; attempt < 50 && releases.length < 2; attempt++) await Bun.sleep(10)
        expect(maxActive).toBeLessThanOrEqual(2)
        expect(active).toBe(2)

        const draining = flushAll()
        // Release in-flight and queued batches as they arrive.
        for (let round = 0; round < 50; round++) {
            while (releases.length > 0) releases.shift()!()
            await Bun.sleep(10)
            if (exportedCount >= 8 && active === 0) break
        }
        await draining
        expect(maxActive).toBe(2)
        expect(exportedCount).toBe(8)
    } finally {
        while (releases.length > 0) releases.shift()!()
        await stop()
        collector.stop(true)
        delete process.env.OTLP_EXPORT_TRACES_ENDPOINT
        delete process.env.OTLP_EXPORT_BATCH_SIZE
        delete process.env.OTLP_EXPORT_FLUSH_INTERVAL_MS
    }
})
