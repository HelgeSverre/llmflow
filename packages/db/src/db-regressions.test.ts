import { afterAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { migrate } from './migrations'

const directory = mkdtempSync(path.join(tmpdir(), 'llmflow-db-regressions-'))
const dbFile = path.join(directory, 'nested', 'test.db')

// Seed a legacy row with trace_id = NULL and a legacy log with body = 'null' before opening via @llmflow/db.
{
    const seedDir = path.dirname(dbFile)
    const initDb = new Database(
        (() => {
            Bun.spawnSync(['mkdir', '-p', seedDir])
            return dbFile
        })(),
        { create: true },
    )
    migrate(initDb)
    initDb.close()
}

process.env.DATA_DIR = path.join(directory, 'unused-data-dir')
process.env.DB_PATH = dbFile
const db = await import('./index')

afterAll(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
})

describe('DB_PATH directory creation', () => {
    test('opening DB_PATH does not create unused DATA_DIR', () => {
        expect(existsSync(path.join(directory, 'unused-data-dir'))).toBe(false)
        expect(existsSync(dbFile)).toBe(true)
    })

    test(':memory: DB_PATH does not create DATA_DIR', () => {
        const unusedDir = path.join(directory, 'never-created-memory')
        const child = Bun.spawnSync(
            [
                process.execPath,
                '-e',
                `const db = await import(${JSON.stringify(path.join(import.meta.dir, 'index.ts'))}); console.log(JSON.stringify(db.getStats())); db.close()`,
            ],
            {
                env: { ...process.env, DATA_DIR: unusedDir, DB_PATH: ':memory:' },
                stdout: 'pipe',
                stderr: 'pipe',
            },
        )
        expect(child.exitCode).toBe(0)
        expect(existsSync(unusedDir)).toBe(false)
        expect(JSON.parse(child.stdout.toString().trim())).toEqual({
            request_count: 0,
            total_tokens: 0,
            total_cost: 0,
            total_duration_ms: 0,
            error_count: 0,
            avg_duration_ms: 0,
        })
    })

    test('custom nested DB_PATH creates only its parent directory', () => {
        const customDb = path.join(directory, 'deep', 'nested', 'custom.db')
        const ignoredDataDir = path.join(directory, 'ignored-data-dir')
        const child = Bun.spawnSync(
            [
                process.execPath,
                '-e',
                `const db = await import(${JSON.stringify(path.join(import.meta.dir, 'index.ts'))}); db.close()`,
            ],
            {
                env: { ...process.env, DATA_DIR: ignoredDataDir, DB_PATH: customDb },
                stdout: 'pipe',
                stderr: 'pipe',
            },
        )
        expect(child.exitCode).toBe(0)
        expect(existsSync(customDb)).toBe(true)
        expect(existsSync(ignoredDataDir)).toBe(false)
    })
})

describe('Failed spans & getStats', () => {
    test('empty DB getStats returns 0 error_count (not null)', () => {
        expect(db.getStats()).toEqual({
            request_count: 0,
            total_tokens: 0,
            total_cost: 0,
            total_duration_ms: 0,
            error_count: 0,
            avg_duration_ms: 0,
        })
    })

    test('isFailedSpan matches FAILED_SPAN_SQL semantics', () => {
        expect(db.isFailedSpan({ status: 500, error: null })).toBe(true)
        expect(db.isFailedSpan({ status: 400, error: '' })).toBe(true)
        expect(db.isFailedSpan({ status: 200, error: 'rate limit' })).toBe(true)
        expect(db.isFailedSpan({ status: null, error: 'boom' })).toBe(true)
        expect(db.isFailedSpan({ status: 200, error: null })).toBe(false)
        expect(db.isFailedSpan({ status: 200, error: '' })).toBe(false)
        expect(db.isFailedSpan({ status: null, error: null })).toBe(false)
        expect(db.isFailedSpan({})).toBe(false)
    })

    test('getStats counts spans with non-empty error even when status < 400 or null', () => {
        db.insertSpans([
            { id: 'stat-ok', timestamp: 1000, status: 200, duration_ms: 10 },
            { id: 'stat-500', timestamp: 1001, status: 500, duration_ms: 20 },
            { id: 'stat-err-200', timestamp: 1002, status: 200, error: 'timeout', duration_ms: 30 },
            { id: 'stat-err-null', timestamp: 1003, status: null, error: 'crash', duration_ms: 40 },
        ])
        expect(db.getStats().error_count).toBe(3)
        expect(db.getStats().request_count).toBe(4)
    })
})

describe('Falsy values, null log bodies & legacy trace_id NULL', () => {
    test('insertSpan preserves falsy input/output values (0, false, empty string)', () => {
        db.insertSpans([
            { id: 'falsy-1', timestamp: 2000, input: 0, output: false },
            { id: 'falsy-2', timestamp: 2001, input: '', output: 0 },
            { id: 'falsy-3', timestamp: 2002, input: undefined, output: null },
        ])
        const r1 = db.parseTraceRow(db.getSpanById('falsy-1') as Record<string, unknown>)
        const r2 = db.parseTraceRow(db.getSpanById('falsy-2') as Record<string, unknown>)
        const r3 = db.parseTraceRow(db.getSpanById('falsy-3') as Record<string, unknown>)
        expect(r1.input).toBe(0)
        expect(r1.output).toBe(false)
        expect(r2.input).toBe('')
        expect(r2.output).toBe(0)
        expect(r3.input).toBeNull()
        expect(r3.output).toBeNull()
    })

    test('insertLog stores null body as SQL NULL and normalizes legacy "null" strings', () => {
        db.insertLogs([
            { id: 'log-null', timestamp: 3000, body: null, service_name: 'body-svc' },
            { id: 'log-undef', timestamp: 3001, body: undefined, service_name: 'body-svc' },
            { id: 'log-false', timestamp: 3002, body: false, service_name: 'body-svc' },
            { id: 'log-zero', timestamp: 3003, body: 0, service_name: 'body-svc' },
            { id: 'log-empty', timestamp: 3004, body: '', service_name: 'body-svc' },
            { id: 'log-legacy-null', timestamp: 3005, body: 'null', service_name: 'body-svc' },
        ])

        expect(db.getLogById('log-null')?.body).toBeNull()
        expect(db.getLogById('log-undef')?.body).toBeNull()
        expect(db.getLogById('log-false')?.body).toBe('false')
        expect(db.getLogById('log-zero')?.body).toBe('0')
        expect(db.getLogById('log-empty')?.body).toBe('')
        expect(db.getLogById('log-legacy-null')?.body).toBeNull()

        const list = db.getLogs({ filters: { service_name: 'body-svc' } }) as Record<
            string,
            unknown
        >[]
        expect(list.find((l) => l.id === 'log-null')?.body).toBeNull()
        expect(list.find((l) => l.id === 'log-legacy-null')?.body).toBeNull()
        expect(db.getLogCount({ service_name: 'body-svc', q: 'null' })).toBe(0)
    })

    test('getSpansByTraceId and getSpans trace_id filter find legacy rows with trace_id IS NULL', () => {
        const legacyDb = new Database(dbFile)
        legacyDb
            .query(
                "INSERT INTO spans (id, timestamp, trace_id, span_name) VALUES ('legacy-null-tid', 2500, NULL, 'legacy-span')",
            )
            .run()
        legacyDb.close()

        expect(db.getSpansByTraceId('legacy-null-tid')).toHaveLength(1)
        expect(db.getSpans({ filters: { trace_id: 'legacy-null-tid' } })).toHaveLength(1)
    })
})

describe('Shared filters, getLogCount & LIKE wildcard escaping', () => {
    test('getLogCount honors all filters and escapes LIKE wildcards', () => {
        db.insertLogs([
            {
                id: 'lf-1',
                timestamp: 4000,
                service_name: 'svc-a',
                event_name: 'ev-a',
                trace_id: 'tr-1',
                severity_number: 17,
                body: '100%_raw\\path match',
            },
            {
                id: 'lf-2',
                timestamp: 4500,
                service_name: 'svc-a',
                event_name: 'ev-a',
                trace_id: 'tr-2',
                severity_number: 9,
                body: '100XXraw/path decoy',
            },
            {
                id: 'lf-3',
                timestamp: 5000,
                service_name: 'svc-b',
                event_name: 'ev-b',
                trace_id: 'tr-1',
                severity_number: 17,
                body: 'other',
            },
        ])

        expect(db.getLogCount({ trace_id: 'tr-1' })).toBe(2)
        expect(db.getLogCount({ trace_id: 'tr-1', service_name: 'svc-a' })).toBe(1)
        expect(db.getLogCount({ severity_min: 17, service_name: 'svc-a' })).toBe(1)
        expect(db.getLogCount({ date_from: 4200, date_to: 4800, service_name: 'svc-a' })).toBe(1)
        expect(db.getLogCount({ q: '100%_raw\\path' })).toBe(1)
        expect(db.getLogs({ filters: { q: '100%_raw\\path' } })).toHaveLength(1)
    })

    test('span and session LIKE search escapes %, _ and \\', () => {
        db.insertSpans([
            {
                id: 'like-match',
                trace_id: 'like-trace-1',
                timestamp: 6000,
                span_name: 'calc_50%\\done',
                session_id: 'sess_50%\\a',
            },
            {
                id: 'like-decoy',
                trace_id: 'like-trace-2',
                timestamp: 6001,
                span_name: 'calcX500/done',
                session_id: 'sessX500/b',
            },
        ])

        const matchingSpans = db.getSpans({ filters: { q: '_50%\\' } }) as Record<string, unknown>[]
        expect(matchingSpans.map((s) => s.id)).toEqual(['like-match'])

        expect(db.getSessionCount('_50%\\')).toBe(1)
        expect(db.getSessions({ q: '_50%\\' }).map((s) => s.session_id)).toEqual(['sess_50%\\a'])
        expect(db.getSessionCount('')).toBeGreaterThanOrEqual(2)
    })
})

describe('Metrics summary, future timestamps & token usage', () => {
    test('getMetricsSummary includes future-skewed metrics when date_to is omitted', () => {
        const future = Date.now() + 120_000
        db.insertMetric({
            id: 'future-metric',
            timestamp: future,
            name: 'skew.gauge',
            metric_type: 'gauge',
            value_double: 99,
            service_name: 'skew-svc',
        })
        const summary = db.getMetricsSummary({ name: 'skew.gauge' }) as Record<string, unknown>[]
        expect(summary).toHaveLength(1)
        expect(summary[0]?.avg_value).toBe(99)

        const bounded = db.getMetricsSummary({ name: 'skew.gauge', date_to: Date.now() })
        expect(bounded).toHaveLength(0)
    })

    test('getTokenUsage sums histogram value_double and reads OTel gen_ai attributes', () => {
        db.insertMetrics([
            {
                id: 'tok-hist-1',
                timestamp: 7000,
                name: 'gen_ai.client.token.usage',
                metric_type: 'histogram',
                value_int: 3,
                value_double: 450,
                service_name: 'otel-svc',
                attributes: {
                    'gen_ai.response.model': 'gpt-4o-2024-08-06',
                    'gen_ai.request.model': 'gpt-4o',
                    'gen_ai.token.type': 'output',
                },
            },
            {
                id: 'tok-hist-2',
                timestamp: 7001,
                name: 'gen_ai.client.token.usage',
                metric_type: 'histogram',
                value_int: 2,
                value_double: 150,
                service_name: 'otel-svc',
                attributes: {
                    'gen_ai.request.model': 'claude-sonnet',
                    'gen_ai.token.type': 'input',
                },
            },
        ])

        const usage = db.getTokenUsage() as Record<string, unknown>[]
        expect(
            usage.find((r) => r.service_name === 'otel-svc' && r.token_type === 'output'),
        ).toEqual({
            service_name: 'otel-svc',
            model: 'gpt-4o-2024-08-06',
            token_type: 'output',
            total_tokens: 450,
        })
        expect(
            usage.find((r) => r.service_name === 'otel-svc' && r.token_type === 'input'),
        ).toEqual({
            service_name: 'otel-svc',
            model: 'claude-sonnet',
            token_type: 'input',
            total_tokens: 150,
        })
    })
})

describe('Sessions, analytics & has_child_error', () => {
    test('getSessionTraces picks earliest span as root_span_id for partial traces', () => {
        db.insertSpans([
            {
                id: 'a-later-span',
                trace_id: 'partial-trace',
                parent_id: 'missing-root',
                timestamp: 8200,
                session_id: 'partial-session',
                span_name: 'later',
            },
            {
                id: 'z-earliest-span',
                trace_id: 'partial-trace',
                parent_id: 'missing-root',
                timestamp: 8100,
                session_id: 'partial-session',
                span_name: 'earliest',
            },
        ])

        const traces = db.getSessionTraces('partial-session') as Record<string, unknown>[]
        expect(traces).toHaveLength(1)
        expect(traces[0]?.root_span_id).toBe('z-earliest-span')
        expect(traces[0]?.name).toBe('earliest')
    })

    test('getDailyStats and getCostByService guard non-finite and excessive days', () => {
        for (const bad of [NaN, Infinity, -Infinity, -5, 0]) {
            expect(db.getDailyStats({ days: bad })).toEqual([])
            expect(db.getCostByService({ days: bad })).toEqual([])
        }
        const huge = db.getDailyStats({ days: 1_000_000 })
        expect(huge.length).toBeGreaterThan(3600)
        expect(huge.length).toBeLessThanOrEqual(3652)
    })

    test('getModelAggregates returns deterministic MAX(provider)', () => {
        const now = Date.now()
        db.insertSpans([
            { id: 'ma-1', timestamp: now, model: 'shared-model', provider: 'anthropic' },
            { id: 'ma-2', timestamp: now + 1, model: 'shared-model', provider: null },
            { id: 'ma-3', timestamp: now + 2, model: 'shared-model', provider: 'openai' },
        ])
        const row = db
            .getModelAggregates({ from: now - 1000 })
            .find((m) => m.model === 'shared-model')
        expect(row?.provider).toBe('openai')
        expect(row?.request_count).toBe(3)
    })

    test('getSpans computes has_child_error across deep trees, paging and cycles', () => {
        db.insertSpans([
            { id: 'tree-root', trace_id: 'err-tree', timestamp: 9000, status: 200 },
            {
                id: 'tree-mid',
                trace_id: 'err-tree',
                parent_id: 'tree-root',
                timestamp: 9001,
                status: 200,
            },
            {
                id: 'tree-leaf',
                trace_id: 'err-tree',
                parent_id: 'tree-mid',
                timestamp: 9002,
                status: 200,
                error: 'leaf failed',
            },
            { id: 'self-err', trace_id: 'self-err-tree', timestamp: 9003, status: 500 },
            {
                id: 'self-err-child',
                trace_id: 'self-err-tree',
                parent_id: 'self-err',
                timestamp: 9004,
                status: 200,
            },
            {
                id: 'cyc-a',
                trace_id: 'cyc-tree',
                parent_id: 'cyc-b',
                timestamp: 9005,
                status: 500,
            },
            {
                id: 'cyc-b',
                trace_id: 'cyc-tree',
                parent_id: 'cyc-a',
                timestamp: 9006,
                status: 200,
            },
        ])

        const treeRows = db.getSpans({ filters: { trace_id: 'err-tree' } }) as Record<
            string,
            unknown
        >[]
        const byId = new Map(treeRows.map((r) => [r.id, r.has_child_error]))
        expect(byId.get('tree-root')).toBe(1)
        expect(byId.get('tree-mid')).toBe(1)
        expect(byId.get('tree-leaf')).toBe(0)

        // Root still reports has_child_error when intermediate spans are outside the page.
        const pagedRoot = db.getSpans({
            limit: 1,
            offset: 2,
            filters: { trace_id: 'err-tree' },
        }) as Record<string, unknown>[]
        expect(pagedRoot[0]?.id).toBe('tree-root')
        expect(pagedRoot[0]?.has_child_error).toBe(1)

        // Failed root with healthy child has has_child_error === 0.
        const selfRows = db.getSpans({ filters: { trace_id: 'self-err-tree' } }) as Record<
            string,
            unknown
        >[]
        expect(selfRows.find((r) => r.id === 'self-err')?.has_child_error).toBe(0)

        // Cycles terminate cleanly.
        const cycRows = db.getSpans({ filters: { trace_id: 'cyc-tree' } }) as Record<
            string,
            unknown
        >[]
        expect(cycRows.find((r) => r.id === 'cyc-b')?.has_child_error).toBe(1)
    })
})

describe('Retention eviction & subscriber notifications', () => {
    test('evicted spans, logs and metrics are not emitted and multi-subscriber clones stay isolated', () => {
        const script = `
            const db = await import(${JSON.stringify(path.join(import.meta.dir, 'index.ts'))})
            const emittedSpans = []
            const emittedLogs = []
            const emittedMetrics = []
            const secondSeen = []

            db.subscribeSpans((s) => {
                emittedSpans.push(s.id)
                if (s.attributes) s.attributes.mutated = true
            })
            db.subscribeSpans((s) => {
                secondSeen.push({ id: s.id, mutated: Boolean(s.attributes?.mutated) })
            })
            db.subscribeLogs((l) => emittedLogs.push(l.id))
            db.subscribeMetrics((m) => emittedMetrics.push(m.id))

            // Batch exceeds MAX_SPANS=3: trace old (2 spans) is evicted, trace keep (2 spans) survives.
            db.insertSpans([
                { id: 'old-1', trace_id: 'old', timestamp: 100, attributes: {} },
                { id: 'old-2', trace_id: 'old', timestamp: 101, attributes: {} },
                { id: 'keep-1', trace_id: 'keep', timestamp: 200, attributes: {} },
                { id: 'keep-2', trace_id: 'keep', timestamp: 201, attributes: {} },
            ])

            // Oversized trace (4 > MAX_SPANS=3) is evicted immediately and must not emit.
            db.insertSpans([
                { id: 'big-1', trace_id: 'big', timestamp: 300 },
                { id: 'big-2', trace_id: 'big', timestamp: 301 },
                { id: 'big-3', trace_id: 'big', timestamp: 302 },
                { id: 'big-4', trace_id: 'big', timestamp: 303 },
            ])

            // Batch exceeds MAX_LOGS=3: oldest 2 evicted, newest 3 survive and emit.
            db.insertLogs([
                { id: 'l1', timestamp: 10 },
                { id: 'l2', timestamp: 20 },
                { id: 'l3', timestamp: 30 },
                { id: 'l4', timestamp: 40 },
                { id: 'l5', timestamp: 50 },
            ])

            // Batch exceeds MAX_METRICS=3: oldest 2 evicted, newest 3 survive and emit.
            db.insertMetrics([
                { id: 'm1', timestamp: 10, name: 'm' },
                { id: 'm2', timestamp: 20, name: 'm' },
                { id: 'm3', timestamp: 30, name: 'm' },
                { id: 'm4', timestamp: 40, name: 'm' },
                { id: 'm5', timestamp: 50, name: 'm' },
            ])

            console.log(JSON.stringify({
                emittedSpans,
                secondSeen,
                emittedLogs,
                emittedMetrics,
                spanCount: db.getSpanCount(),
                logCount: db.getLogCount(),
                metricCount: db.getMetricCount(),
            }))
            db.close()
        `
        const child = Bun.spawnSync([process.execPath, '-e', script], {
            env: {
                ...process.env,
                DB_PATH: ':memory:',
                MAX_SPANS: '3',
                MAX_LOGS: '3',
                MAX_METRICS: '3',
            },
            stdout: 'pipe',
            stderr: 'pipe',
        })
        expect({ code: child.exitCode, stderr: child.stderr.toString() }).toEqual({
            code: 0,
            stderr: '',
        })
        const result = JSON.parse(child.stdout.toString().trim())
        expect(result.emittedSpans).toEqual(['keep-1', 'keep-2'])
        expect(result.secondSeen).toEqual([
            { id: 'keep-1', mutated: false },
            { id: 'keep-2', mutated: false },
        ])
        expect(result.emittedLogs).toEqual(['l3', 'l4', 'l5'])
        expect(result.emittedMetrics).toEqual(['m3', 'm4', 'm5'])
        expect(result.spanCount).toBe(2)
        expect(result.logCount).toBe(3)
        expect(result.metricCount).toBe(3)
    })
})
