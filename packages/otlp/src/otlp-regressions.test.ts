import { afterAll, describe, expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'

process.env.DB_PATH = ':memory:'
process.env.PRICING_URL = 'https://127.0.0.1:1/pricing.json'
const db = await import('@llmflow/db')
const { extractAnyValue } = await import('./attributes')
const { normalizeId } = await import('./ids')
const { processOtlpLogs } = await import('./logs')
const { processOtlpMetrics } = await import('./metrics')
const { processOtlpTraces } = await import('./traces')
const { decodeOtlpRequest } = await import('./transport')

afterAll(() => db.close())

describe('OTLP traces ingestion regressions', () => {
    test('rejects spans with missing or blank spanId without rejecting valid siblings', () => {
        const result = processOtlpTraces({
            resourceSpans: [
                {
                    scopeSpans: [
                        {
                            spans: [
                                { traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'missing-id' },
                                {
                                    traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                                    spanId: '---',
                                    name: 'dashes-only',
                                },
                                {
                                    traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                                    spanId: '1111111111111111',
                                    name: 'valid-span',
                                },
                            ],
                        },
                    ],
                },
            ],
        })
        expect(result.accepted).toBe(1)
        expect(result.rejected).toBe(2)
        expect(db.getSpanById('1111111111111111')).toBeTruthy()
    })

    test('prefers gen_ai.response.model, lowercases span name heuristics, lets span attrs win and omits _spanName', () => {
        const result = processOtlpTraces({
            resourceSpans: [
                {
                    resource: {
                        attributes: [
                            { key: 'service.name', value: { stringValue: 'otlp-svc' } },
                            { key: 'env', value: { stringValue: 'resource-env' } },
                        ],
                    },
                    scopeSpans: [
                        {
                            spans: [
                                {
                                    traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                                    spanId: '2222222222222222',
                                    name: 'VectorSearch',
                                    attributes: [
                                        { key: 'env', value: { stringValue: 'span-env' } },
                                        {
                                            key: 'gen_ai.request.model',
                                            value: { stringValue: 'gpt-4o' },
                                        },
                                        {
                                            key: 'gen_ai.response.model',
                                            value: { stringValue: 'gpt-4o-2024-08-06' },
                                        },
                                        {
                                            key: 'gen_ai.usage.input_tokens',
                                            value: { stringValue: '100' },
                                        },
                                        {
                                            key: 'gen_ai.usage.output_tokens',
                                            value: { stringValue: '50' },
                                        },
                                        {
                                            key: 'gen_ai.usage.reasoning.output_tokens',
                                            value: { stringValue: 'bad' },
                                        },
                                    ],
                                },
                                {
                                    traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                                    spanId: '3333333333333333',
                                    name: 'EmbedDocuments',
                                },
                            ],
                        },
                    ],
                },
            ],
        })
        expect(result).toEqual({ accepted: 2, rejected: 0, errors: [] })

        const searchSpan = db.parseTraceRow(
            db.getSpanById('2222222222222222') as Record<string, unknown>,
        )
        expect(searchSpan.model).toBe('gpt-4o-2024-08-06')
        expect(searchSpan.span_type).toBe('retrieval')
        expect(searchSpan.prompt_tokens).toBe(100)
        expect(searchSpan.completion_tokens).toBe(50)
        expect(searchSpan.total_tokens).toBe(150)
        const attrs = searchSpan.attributes as Record<string, unknown>
        expect(attrs.env).toBe('span-env')
        expect('_spanName' in attrs).toBe(false)
        expect('reasoning_output_tokens' in attrs).toBe(false)

        const embedSpan = db.getSpanById('3333333333333333') as Record<string, unknown>
        expect(embedSpan.span_type).toBe('embedding')
    })

    test('duplicate spanId falls back per-span so valid spans in the batch are still accepted', () => {
        const result = processOtlpTraces({
            resourceSpans: [
                {
                    scopeSpans: [
                        {
                            spans: [
                                {
                                    traceId: 'cccccccccccccccccccccccccccccccc',
                                    spanId: '1111111111111111',
                                    name: 'duplicate',
                                },
                                {
                                    traceId: 'cccccccccccccccccccccccccccccccc',
                                    spanId: '4444444444444444',
                                    name: 'fresh-sibling',
                                },
                            ],
                        },
                    ],
                },
            ],
        })
        expect(result.accepted).toBe(1)
        expect(result.rejected).toBe(1)
        expect(db.getSpanById('4444444444444444')).toBeTruthy()
    })
})

describe('OTLP attributes & logs regressions', () => {
    test('extractAnyValue supports intAsString recursively and logs reuse it', () => {
        const sample = {
            kvlistValue: {
                values: [
                    { key: 'count', value: { intValue: '42' } },
                    { key: 'list', value: { arrayValue: { values: [{ intValue: '7' }] } } },
                ],
            },
        }
        expect(extractAnyValue(sample)).toEqual({ count: 42, list: [7] })
        expect(extractAnyValue(sample, { intAsString: true })).toEqual({
            count: '42',
            list: ['7'],
        })

        const result = processOtlpLogs({
            resourceLogs: [
                {
                    resource: {
                        attributes: [{ key: 'service.name', value: { stringValue: 'log-svc' } }],
                    },
                    scopeLogs: [
                        {
                            logRecords: [{ body: sample }, { body: undefined }],
                        },
                    ],
                },
            ],
        })
        expect(result).toEqual({ accepted: 2, rejected: 0, errors: [] })
        const rows = db.getLogs({ filters: { service_name: 'log-svc' } }) as Record<
            string,
            unknown
        >[]
        expect(rows.some((r) => r.body === JSON.stringify({ count: '42', list: ['7'] }))).toBe(true)
        expect(rows.some((r) => r.body === null)).toBe(true)
    })

    test('normalizeId trims whitespace and rejects empty/dash-only IDs', () => {
        expect(normalizeId('  AB-CD  ')).toBe('abcd')
        expect(normalizeId('---')).toBeNull()
        expect(normalizeId('   ')).toBeNull()
    })
})

describe('OTLP metrics regressions', () => {
    test('isolates bad datapoints within a metric and guards parseInt against NaN', () => {
        const result = processOtlpMetrics({
            resourceMetrics: [
                {
                    resource: {
                        attributes: [{ key: 'service.name', value: { stringValue: 'metric-svc' } }],
                    },
                    scopeMetrics: [
                        {
                            metrics: [
                                {
                                    name: 'resilient.counter',
                                    sum: {
                                        dataPoints: [
                                            null as any,
                                            {
                                                asInt: 'not-a-number',
                                                timeUnixNano: '1700000000000000000',
                                            },
                                            { asInt: '42', timeUnixNano: '1700000001000000000' },
                                        ],
                                    },
                                },
                                {
                                    name: 'resilient.hist',
                                    histogram: {
                                        dataPoints: [
                                            {
                                                count: 'bad',
                                                sum: Number.NaN,
                                                bucketCounts: ['bad', '5'],
                                                explicitBounds: [10],
                                            },
                                        ],
                                    },
                                },
                            ],
                        },
                    ],
                },
            ],
        })
        expect(result.rejected).toBe(1)
        expect(result.accepted).toBe(3)

        const counters = db.getMetrics({
            filters: { name: 'resilient.counter' },
        }) as Record<string, unknown>[]
        expect(counters).toHaveLength(2)
        expect(counters.map((r) => r.value_int).sort((a, b) => Number(a) - Number(b))).toEqual([
            null,
            42,
        ])

        const [hist] = db.getMetrics({
            filters: { name: 'resilient.hist' },
        }) as Record<string, unknown>[]
        expect(hist?.value_int).toBe(0)
        expect(hist?.value_double).toBe(0)
        expect(JSON.parse(hist?.histogram_data as string)).toMatchObject({
            count: 0,
            sum: 0,
            bucketCounts: [0, 5],
        })
    })
})

describe('OTLP async gzip transport', () => {
    test('decodes valid gzip JSON and rejects corrupt or oversized gzip asynchronously', async () => {
        const validPayload = { resourceSpans: [] }
        const okReq = new Request('http://127.0.0.1/v1/traces', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-encoding': 'gzip',
            },
            body: gzipSync(Buffer.from(JSON.stringify(validPayload))),
        })
        const decoded = await decodeOtlpRequest(okReq, 'trace')
        expect(decoded.body).toEqual(validPayload)

        const badReq = new Request('http://127.0.0.1/v1/traces', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-encoding': 'gzip',
            },
            body: 'not-gzip',
        })
        await expect(decodeOtlpRequest(badReq, 'trace')).rejects.toMatchObject({ status: 400 })

        const bombReq = new Request('http://127.0.0.1/v1/traces', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-encoding': 'gzip',
            },
            body: gzipSync(Buffer.alloc(17 * 1024 * 1024, 32)),
        })
        await expect(decodeOtlpRequest(bombReq, 'trace')).rejects.toMatchObject({ status: 413 })
    })
})
