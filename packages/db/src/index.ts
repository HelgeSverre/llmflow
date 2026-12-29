import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { config } from '@llmflow/shared/config'
import { sanitizeHeaders, sanitizePath } from '@llmflow/shared/redaction'
import { migrate } from './migrations'

const DB_PATH = config.dbPath
const MAX_SPANS = config.maxSpans
const MAX_LOGS = Math.max(1, config.maxLogs)
const MAX_METRICS = Math.max(1, config.maxMetrics)
const MAX_ANALYTICS_DAYS = 3650

if (DB_PATH !== ':memory:') {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })
}

const db = new Database(DB_PATH, { create: true })

// Enable WAL so concurrent writers (OTLP ingest, proxy logging) and readers
// (dashboard polling, WebSocket fanout) don't serialize through a single
// rollback journal. busy_timeout gives statements a grace period before
// surfacing SQLITE_BUSY to the caller.
db.exec('PRAGMA journal_mode=WAL')
db.exec('PRAGMA busy_timeout=5000')
db.exec('PRAGMA synchronous=NORMAL')
db.exec('PRAGMA secure_delete=ON')

function failedSpanSql(alias?: string) {
    const col = (name: string) => (alias ? `${alias}.${name}` : name)
    return `(${col('status')} >= 400 OR COALESCE(${col('error')}, '') != '')`
}

export const FAILED_SPAN_SQL = failedSpanSql()

export function isFailedSpan(span: Pick<Span, 'status' | 'error'>): boolean {
    return (span.status != null && span.status >= 400) || Boolean(span.error)
}

function likePattern(query: string): string {
    return `%${query.replace(/[\\%_]/g, '\\$&')}%`
}

// Parse a JSON column that may be NULL, empty, or malformed (e.g. a
// passthrough body that wasn't actually JSON). Never throws.
export function safeJson<T>(raw: unknown, fallback: T): T {
    if (raw == null || raw === '') return fallback
    if (typeof raw !== 'string') return raw as T
    try {
        return JSON.parse(raw) as T
    } catch {
        return fallback
    }
}

// The JSON-encoded columns of a spans row and the value each gets when missing or malformed.
const TRACE_JSON_COLUMNS: Record<string, unknown> = {
    request_headers: {},
    request_body: {},
    response_headers: {},
    response_body: {},
    input: null,
    output: null,
    attributes: {},
    tags: [],
}

/** A spans row with its JSON columns decoded; every endpoint that returns span detail uses it. */
export function parseTraceRow<T extends Record<string, unknown>>(row: T): T {
    const parsed: Record<string, unknown> = { ...row }
    for (const [column, fallback] of Object.entries(TRACE_JSON_COLUMNS))
        if (column in row) parsed[column] = safeJson(row[column], fallback)
    return parsed as T
}

migrate(db)

// Prepared statements using bun:sqlite query()
const insertTraceStmt = db.query(`
    INSERT INTO spans (
        id, timestamp, duration_ms,
        provider, model,
        prompt_tokens, completion_tokens, total_tokens,
        estimated_cost, status, error,
        request_method, request_path, request_headers, request_body,
        response_status, response_headers, response_body,
        tags, trace_id, parent_id,
        span_type, span_name, input, output, attributes, service_name,
        session_id, conversation_id, agent_name
    ) VALUES (
        $id, $timestamp, $duration_ms,
        $provider, $model,
        $prompt_tokens, $completion_tokens, $total_tokens,
        $estimated_cost, $status, $error,
        $request_method, $request_path, $request_headers, $request_body,
        $response_status, $response_headers, $response_body,
        $tags, $trace_id, $parent_id,
        $span_type, $span_name, $input, $output, $attributes, $service_name,
        $session_id, $conversation_id, $agent_name
    )
`)

const getSpanCountStmt = db.query('SELECT span_count FROM retention_counts WHERE id = 1')
const getLogCountTotalStmt = db.query('SELECT log_count FROM retention_counts WHERE id = 1')
const getMetricCountTotalStmt = db.query('SELECT metric_count FROM retention_counts WHERE id = 1')
const findOversizedTraceStmt = db.query(
    'SELECT trace_id FROM trace_groups WHERE trace_id = ? AND span_count > ?',
)
const findOldestTraceStmt = db.query(
    'SELECT trace_id FROM trace_groups ORDER BY latest_timestamp, trace_id LIMIT 1',
)
const recordEvictedTraceStmt = db.query('INSERT OR REPLACE INTO evicted_traces VALUES (?, ?)')
const deleteTraceSpansStmt = db.query('DELETE FROM spans WHERE COALESCE(trace_id, id) = ?')
const trimEvictedTracesStmt = db.query(
    'DELETE FROM evicted_traces WHERE trace_id NOT IN (SELECT trace_id FROM evicted_traces ORDER BY evicted_at DESC LIMIT ?)',
)

function pruneTraces(insertedTraceIds: Iterable<string>): Set<string> {
    const evicted = new Set<string>()
    const insertedList = [...new Set(insertedTraceIds)]
    const count = () => (getSpanCountStmt.get() as { span_count: number }).span_count
    while (count() > MAX_SPANS) {
        let oversized: { trace_id: string } | null = null
        for (const traceId of insertedList) {
            if (evicted.has(traceId)) continue
            oversized = findOversizedTraceStmt.get(traceId, MAX_SPANS) as {
                trace_id: string
            } | null
            if (oversized) break
        }
        const oldest = oversized || (findOldestTraceStmt.get() as { trace_id: string } | null)
        if (!oldest) break
        const id = oldest.trace_id
        evicted.add(id)
        recordEvictedTraceStmt.run(id, Date.now())
        deleteTraceSpansStmt.run(id)
        trimEvictedTracesStmt.run(MAX_SPANS)
    }
    return evicted
}

export function wasTraceEvicted(traceId: string): boolean {
    return !!db.query('SELECT 1 FROM evicted_traces WHERE trace_id=?').get(traceId)
}

const insertLogStmt = db.query(`
    INSERT INTO logs (
        id, timestamp, observed_timestamp,
        severity_number, severity_text,
        body, trace_id, span_id,
        event_name, service_name, scope_name,
        attributes, resource_attributes
    ) VALUES (
        $id, $timestamp, $observed_timestamp,
        $severity_number, $severity_text,
        $body, $trace_id, $span_id,
        $event_name, $service_name, $scope_name,
        $attributes, $resource_attributes
    )
`)

const deleteLogOverflowStmt = db.query(`
    DELETE FROM logs
    WHERE id IN (
        SELECT id FROM logs ORDER BY timestamp ASC, rowid ASC LIMIT $excess
    )
    RETURNING id
`)

function pruneLogs(): Set<string> {
    const { log_count } = getLogCountTotalStmt.get() as { log_count: number }
    const excess = log_count - MAX_LOGS
    if (excess <= 0) return new Set()
    const rows = deleteLogOverflowStmt.all({ $excess: excess }) as { id: string }[]
    return new Set(rows.map((row) => row.id))
}

const insertMetricStmt = db.query(`
    INSERT INTO metrics (
        id, timestamp,
        name, description, unit, metric_type,
        value_int, value_double, histogram_data,
        service_name, scope_name,
        attributes, resource_attributes,
        aggregation_temporality, is_monotonic, start_time_unix_nano, time_unix_nano, series_key
    ) VALUES (
        $id, $timestamp,
        $name, $description, $unit, $metric_type,
        $value_int, $value_double, $histogram_data,
        $service_name, $scope_name,
        $attributes, $resource_attributes,
        $aggregation_temporality, $is_monotonic, $start_time_unix_nano, $time_unix_nano, $series_key
    )
`)

const deleteMetricOverflowStmt = db.query(`
    DELETE FROM metrics
    WHERE id IN (
        SELECT id FROM metrics ORDER BY timestamp ASC, rowid ASC LIMIT $excess
    )
    RETURNING id
`)

function pruneMetrics(): Set<string> {
    const { metric_count } = getMetricCountTotalStmt.get() as { metric_count: number }
    const excess = metric_count - MAX_METRICS
    if (excess <= 0) return new Set()
    const rows = deleteMetricOverflowStmt.all({ $excess: excess }) as { id: string }[]
    return new Set(rows.map((row) => row.id))
}

type Subscriber<T> = (record: T) => void | Promise<void>
function subscriptions<T>() {
    const listeners = new Set<Subscriber<T>>()
    return {
        subscribe(fn: Subscriber<T>) {
            listeners.add(fn)
            return () => {
                listeners.delete(fn)
            }
        },
        emit(record: T) {
            if (listeners.size === 0) return
            const clone = listeners.size > 1
            for (const fn of listeners) {
                try {
                    Promise.resolve(fn(clone ? structuredClone(record) : record)).catch(() => {})
                } catch {
                    /* Persistence and other subscribers must still succeed. */
                }
            }
        },
    }
}
const traceSubscriptions = subscriptions<Span>()
const logSubscriptions = subscriptions<Log>()
const metricSubscriptions = subscriptions<Metric>()
export const subscribeSpans = traceSubscriptions.subscribe
export const subscribeLogs = logSubscriptions.subscribe
export const subscribeMetrics = metricSubscriptions.subscribe

export function spanSummary(trace: Span): SpanSummary {
    return {
        id: trace.id,
        timestamp: trace.timestamp,
        duration_ms: trace.duration_ms ?? null,
        model: trace.model || null,
        total_tokens: trace.total_tokens || 0,
        estimated_cost: trace.estimated_cost || 0,
        status: trace.status ?? null,
        trace_id: trace.trace_id || trace.id,
        parent_id: trace.parent_id || null,
        span_type: trace.span_type || 'llm',
        span_name: trace.span_name || null,
        service_name: trace.service_name || null,
    }
}
export function logSummary(log: Log): LogSummary {
    return {
        id: log.id,
        timestamp: log.timestamp,
        severity_text: log.severity_text || null,
        event_name: log.event_name || null,
        service_name: log.service_name || null,
        trace_id: log.trace_id || null,
        body:
            log.body == null
                ? null
                : (typeof log.body === 'string' ? log.body : JSON.stringify(log.body)).slice(
                      0,
                      200,
                  ),
    }
}
export function metricSummary(metric: Metric): MetricSummary {
    return {
        id: metric.id,
        timestamp: metric.timestamp,
        name: metric.name,
        metric_type: metric.metric_type || 'gauge',
        value_int: metric.value_int,
        value_double: metric.value_double,
        service_name: metric.service_name || null,
    }
}

// Types
export interface Span {
    id: string
    timestamp: number
    duration_ms?: number | null
    provider?: string | null
    model?: string | null
    prompt_tokens?: number | null
    completion_tokens?: number | null
    total_tokens?: number | null
    estimated_cost?: number | null
    status?: number | null
    error?: string | null
    request_method?: string | null
    request_path?: string | null
    request_headers?: Record<string, string> | null
    request_body?: unknown | null
    response_status?: number | null
    response_headers?: Record<string, string> | null
    response_body?: unknown | null
    tags?: string[] | null
    trace_id?: string | null
    parent_id?: string | null
    span_type?: string | null
    span_name?: string | null
    input?: unknown | null
    output?: unknown | null
    attributes?: Record<string, unknown> | null
    service_name?: string | null
    session_id?: string | null
    conversation_id?: string | null
    agent_name?: string | null
}

export interface SpanSummary {
    id: string
    timestamp: number
    duration_ms: number | null
    model: string | null
    total_tokens: number
    estimated_cost: number
    status: number | null
    trace_id: string
    parent_id: string | null
    span_type: string
    span_name: string | null
    service_name: string | null
}

export interface Log {
    id: string
    timestamp: number
    observed_timestamp?: number | null
    severity_number?: number | null
    severity_text?: string | null
    body?: string | unknown | null
    trace_id?: string | null
    span_id?: string | null
    event_name?: string | null
    service_name?: string | null
    scope_name?: string | null
    attributes?: Record<string, unknown> | null
    resource_attributes?: Record<string, unknown> | null
}

export interface LogSummary {
    id: string
    timestamp: number
    severity_text: string | null
    event_name: string | null
    service_name: string | null
    trace_id: string | null
    body: string | null
}

export interface Metric {
    id: string
    timestamp: number
    name: string
    description?: string | null
    unit?: string | null
    metric_type?: string | null
    value_int?: number | null
    value_double?: number | null
    histogram_data?: unknown | null
    service_name?: string | null
    scope_name?: string | null
    attributes?: Record<string, unknown> | null
    resource_attributes?: Record<string, unknown> | null
    aggregation_temporality?: number | null
    is_monotonic?: boolean | null
    start_time_unix_nano?: string | null
    time_unix_nano?: string | null
    series_key?: string | null
}

export interface MetricSummary {
    id: string
    timestamp: number
    name: string
    metric_type: string
    value_int?: number | null
    value_double?: number | null
    service_name: string | null
}

export interface SpanFilters {
    trace_id?: string
    model?: string
    status?: string
    q?: string
    date_from?: number
    date_to?: number
    provider?: string
    service_name?: string
    session_id?: string
    conversation_id?: string
}

export interface LogFilters {
    service_name?: string
    event_name?: string
    trace_id?: string
    severity_min?: number
    date_from?: number
    date_to?: number
    q?: string
}

export interface MetricFilters {
    name?: string
    service_name?: string
    metric_type?: string
    date_from?: number
    date_to?: number
}

// Span functions
function prepareSpan(trace: Span): Span {
    return {
        ...trace,
        request_headers: sanitizeHeaders(trace.request_headers),
        response_headers: sanitizeHeaders(trace.response_headers),
        request_path: sanitizePath(trace.request_path),
        trace_id: trace.trace_id || trace.id,
    }
}

function runInsertSpan(trace: Span) {
    insertTraceStmt.run({
        $id: trace.id,
        $timestamp: trace.timestamp,
        $duration_ms: trace.duration_ms ?? null,
        $provider: trace.provider || null,
        $model: trace.model || null,
        $prompt_tokens: trace.prompt_tokens ?? 0,
        $completion_tokens: trace.completion_tokens ?? 0,
        $total_tokens: trace.total_tokens ?? 0,
        $estimated_cost: trace.estimated_cost ?? 0,
        $status: trace.status ?? null,
        $error: trace.error || null,
        $request_method: trace.request_method || null,
        $request_path: trace.request_path || null,
        $request_headers: JSON.stringify(trace.request_headers || {}),
        $request_body: JSON.stringify(trace.request_body || {}),
        $response_status: trace.response_status ?? null,
        $response_headers: JSON.stringify(trace.response_headers || {}),
        $response_body: JSON.stringify(trace.response_body || {}),
        $tags: JSON.stringify(trace.tags || []),
        $trace_id: trace.trace_id || trace.id,
        $parent_id: trace.parent_id || null,
        $span_type: trace.span_type || 'llm',
        $span_name: trace.span_name || null,
        $input: JSON.stringify(trace.input ?? null),
        $output: JSON.stringify(trace.output ?? null),
        $attributes: JSON.stringify(trace.attributes || {}),
        $service_name: trace.service_name || null,
        $session_id: trace.session_id || null,
        $conversation_id: trace.conversation_id || null,
        $agent_name: trace.agent_name || null,
    })
}

const insertSpansTx = db.transaction((records: Span[]) => {
    for (const trace of records) runInsertSpan(trace)
    return pruneTraces(records.map((trace) => trace.trace_id!))
})

export function insertSpans(traces: Span[]) {
    if (traces.length === 0) return
    const prepared = traces.map(prepareSpan)
    const evicted = insertSpansTx(prepared)
    for (const trace of prepared) {
        if (!evicted.has(trace.trace_id!)) traceSubscriptions.emit(trace)
    }
}

export function insertSpan(trace: Span) {
    insertSpans([trace])
}

// Compute has_child_error in a single O(edges) recursive query per returned page instead
// of a correlated recursive CTE per row.
const childErrorsStmt = db.query(`
    WITH RECURSIVE
        page(id) AS (SELECT value FROM json_each($ids)),
        descendants(id, parent_id) AS (
            SELECT child.id, child.parent_id
            FROM spans child
            JOIN page p ON child.parent_id = p.id
            UNION
            SELECT child.id, child.parent_id
            FROM spans child
            JOIN descendants d ON child.parent_id = d.id
        ),
        failed_ancestors(id) AS (
            SELECT d.parent_id
            FROM descendants d
            JOIN spans failed ON failed.id = d.id
            WHERE ${failedSpanSql('failed')}
            UNION
            SELECT d.parent_id
            FROM descendants d
            JOIN failed_ancestors f ON d.id = f.id
        )
    SELECT DISTINCT p.id
    FROM page p
    JOIN failed_ancestors f ON f.id = p.id
`)

export function getSpans({ limit = 50, offset = 0, filters = {} as SpanFilters } = {}) {
    const where: string[] = []
    const params: Record<string, string | number> = {}

    if (filters.model) {
        where.push('model = $model')
        params.$model = filters.model
    }

    if (filters.status) {
        if (filters.status === 'error') {
            where.push(FAILED_SPAN_SQL)
        } else if (filters.status === 'success') {
            where.push("(COALESCE(status, 0) < 400 AND COALESCE(error, '') = '')")
        }
    }

    if (filters.q) {
        where.push(
            "(span_name LIKE $q ESCAPE '\\' OR model LIKE $q ESCAPE '\\' OR service_name LIKE $q ESCAPE '\\' OR request_body LIKE $q ESCAPE '\\' OR response_body LIKE $q ESCAPE '\\' OR input LIKE $q ESCAPE '\\' OR output LIKE $q ESCAPE '\\')",
        )
        params.$q = likePattern(filters.q)
    }

    if (filters.date_from != null) {
        where.push('timestamp >= $date_from')
        params.$date_from = filters.date_from
    }

    if (filters.date_to != null) {
        where.push('timestamp <= $date_to')
        params.$date_to = filters.date_to
    }

    if (filters.provider) {
        where.push('provider = $provider')
        params.$provider = filters.provider
    }

    if (filters.trace_id) {
        where.push('COALESCE(trace_id, id) = $trace_id')
        params.$trace_id = filters.trace_id
    }
    if (filters.session_id) {
        where.push(
            `COALESCE(trace_id,id) IN (${SESSION_MEMBERSHIP} SELECT trace_id FROM membership WHERE session_id = $session_id)`,
        )
        params.$session_id = filters.session_id
    }

    if (filters.conversation_id) {
        where.push('conversation_id = $conversation_id')
        params.$conversation_id = filters.conversation_id
    }

    if (filters.service_name) {
        where.push('service_name = $service_name')
        params.$service_name = filters.service_name
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const rows = db
        .query(
            `
        SELECT
            id, timestamp, duration_ms, provider, model,
            prompt_tokens, completion_tokens, total_tokens,
            estimated_cost, status, error, trace_id, parent_id,
            span_type, span_name, service_name,
            session_id, conversation_id, agent_name
        FROM spans
        ${whereSql}
        ORDER BY timestamp DESC
        LIMIT $limit OFFSET $offset
    `,
        )
        .all({ ...params, $limit: limit, $offset: offset }) as Record<string, unknown>[]

    if (rows.length === 0) return rows

    const failedParents = new Set(
        (
            childErrorsStmt.all({
                $ids: JSON.stringify(rows.map((row) => row.id)),
            }) as { id: string }[]
        ).map((row) => row.id),
    )

    for (const row of rows) {
        row.has_child_error = failedParents.has(row.id as string) ? 1 : 0
    }

    return rows
}

export function getSpansByTraceId(traceId: string) {
    return db
        .query(
            `
        SELECT *
        FROM spans
        WHERE COALESCE(trace_id, id) = $traceId
        ORDER BY timestamp ASC
    `,
        )
        .all({ $traceId: traceId })
}

export function getSpanById(id: string) {
    return db.query('SELECT * FROM spans WHERE id = $id').get({ $id: id })
}

export interface Stats {
    request_count: number
    total_tokens: number
    total_cost: number
    total_duration_ms: number
    error_count: number
    avg_duration_ms: number
}

export function getStats(): Stats {
    const row = db
        .query(
            `
        SELECT
            COUNT(*) as request_count,
            COALESCE(SUM(total_tokens), 0) as total_tokens,
            COALESCE(SUM(estimated_cost), 0) as total_cost,
            COALESCE(SUM(duration_ms), 0) as total_duration_ms,
            COALESCE(SUM(CASE WHEN ${FAILED_SPAN_SQL} THEN 1 ELSE 0 END), 0) as error_count
        FROM spans
    `,
        )
        .get() as Omit<Stats, 'avg_duration_ms'>

    const avg_duration_ms = row.request_count > 0 ? row.total_duration_ms / row.request_count : 0

    return { ...row, avg_duration_ms }
}

export function getSpanCount() {
    return (getSpanCountStmt.get() as { span_count: number }).span_count
}

export interface SessionSummary {
    session_id: string
    first_seen: number
    last_seen: number
    trace_count: number
    total_cost: number
    total_tokens: number
    agent_name: string | null
    service_name: string | null
}

// A root annotation wins; otherwise the earliest annotated span owns the logical trace.
// The ID tie-breaker makes conflicting annotations deterministic independent of arrival order.
const SESSION_MEMBERSHIP = `WITH membership AS (
    SELECT trace_id, session_id FROM (
        SELECT COALESCE(trace_id, id) AS trace_id, session_id,
            ROW_NUMBER() OVER (PARTITION BY COALESCE(trace_id, id)
                ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, timestamp, id) AS position
        FROM spans WHERE session_id IS NOT NULL
    ) WHERE position = 1
)`

function buildSessionHaving(q: string) {
    if (!q) return { havingSql: '', params: {} as Record<string, string> }
    return {
        havingSql:
            "HAVING m.session_id LIKE $q ESCAPE '\\' OR MAX(CASE WHEN t.span_name LIKE $q ESCAPE '\\' OR t.agent_name LIKE $q ESCAPE '\\' OR t.service_name LIKE $q ESCAPE '\\' THEN 1 ELSE 0 END) = 1",
        params: { $q: likePattern(q) },
    }
}

export function getSessions({ limit = 50, offset = 0, q = '' } = {}) {
    const { havingSql, params } = buildSessionHaving(q)
    return db
        .query(
            `${SESSION_MEMBERSHIP}
        SELECT m.session_id, MIN(t.timestamp) AS first_seen,
            MAX(t.timestamp + COALESCE(t.duration_ms, 0)) AS last_seen,
            COUNT(DISTINCT m.trace_id) AS trace_count,
            COALESCE(SUM(t.estimated_cost), 0) AS total_cost,
            COALESCE(SUM(t.total_tokens), 0) AS total_tokens,
            MAX(t.agent_name) AS agent_name, MAX(t.service_name) AS service_name
        FROM spans t JOIN membership m ON COALESCE(t.trace_id,t.id) = m.trace_id
        GROUP BY m.session_id
        ${havingSql}
        ORDER BY last_seen DESC LIMIT $limit OFFSET $offset
    `,
        )
        .all({ ...params, $limit: limit, $offset: offset }) as SessionSummary[]
}

export function getSessionTraces(session_id: string) {
    return db
        .query(
            `${SESSION_MEMBERSHIP}
        SELECT m.trace_id, MIN(t.timestamp) AS started_at,
            MAX(t.timestamp + COALESCE(t.duration_ms,0)) AS ended_at,
            COALESCE(SUM(t.estimated_cost),0) AS cost, COALESCE(SUM(t.total_tokens),0) AS tokens,
            COUNT(*) AS span_count, MAX(CASE WHEN ${failedSpanSql('t')} THEN 1 ELSE 0 END) AS has_error,
            (SELECT id FROM spans failed WHERE COALESCE(failed.trace_id,failed.id)=m.trace_id AND ${failedSpanSql('failed')} ORDER BY timestamp,id LIMIT 1) AS error_span_id,
            (SELECT span_name FROM spans named WHERE COALESCE(named.trace_id,named.id)=m.trace_id ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END,timestamp,id LIMIT 1) AS name,
            MAX(t.service_name) AS service_name,
            (SELECT id FROM spans root WHERE COALESCE(root.trace_id,root.id)=m.trace_id ORDER BY CASE WHEN root.parent_id IS NULL THEN 0 ELSE 1 END,root.timestamp,root.id LIMIT 1) AS root_span_id
        FROM spans t JOIN membership m ON COALESCE(t.trace_id,t.id)=m.trace_id
        WHERE m.session_id=$session_id GROUP BY m.trace_id ORDER BY started_at ASC
    `,
        )
        .all({ $session_id: session_id })
}

export function getSessionCount(q = ''): number {
    const { havingSql, params } = buildSessionHaving(q)
    return (
        db
            .query(
                `${SESSION_MEMBERSHIP} SELECT COUNT(*) AS cnt FROM (
        SELECT m.session_id FROM spans t JOIN membership m ON COALESCE(t.trace_id,t.id)=m.trace_id
        GROUP BY m.session_id ${havingSql}
    )`,
            )
            .get(params) as { cnt: number }
    ).cnt
}

// Log functions
function encodeLogBody(body: unknown): string | null {
    if (body == null) return null
    return typeof body === 'string' ? body : JSON.stringify(body)
}

function runInsertLog(log: Log) {
    insertLogStmt.run({
        $id: log.id,
        $timestamp: log.timestamp,
        $observed_timestamp: log.observed_timestamp ?? null,
        $severity_number: log.severity_number ?? null,
        $severity_text: log.severity_text || null,
        $body: encodeLogBody(log.body),
        $trace_id: log.trace_id || null,
        $span_id: log.span_id || null,
        $event_name: log.event_name || null,
        $service_name: log.service_name || null,
        $scope_name: log.scope_name || null,
        $attributes: JSON.stringify(log.attributes || {}),
        $resource_attributes: JSON.stringify(log.resource_attributes || {}),
    })
}

const insertLogsTx = db.transaction((records: Log[]) => {
    for (const log of records) runInsertLog(log)
    return pruneLogs()
})

export function insertLogs(records: Log[]) {
    if (records.length === 0) return
    const evicted = insertLogsTx(records)
    for (const log of records) {
        if (!evicted.has(log.id)) logSubscriptions.emit(log)
    }
}

export function insertLog(log: Log) {
    insertLogs([log])
}

function buildLogWhere(filters: Partial<LogFilters> = {}) {
    const where: string[] = []
    const params: Record<string, string | number> = {}

    if (filters.service_name) {
        where.push('service_name = $service_name')
        params.$service_name = filters.service_name
    }

    if (filters.event_name) {
        where.push('event_name = $event_name')
        params.$event_name = filters.event_name
    }

    if (filters.trace_id) {
        where.push('trace_id = $trace_id')
        params.$trace_id = filters.trace_id
    }

    if (filters.severity_min != null) {
        where.push('severity_number >= $severity_min')
        params.$severity_min = filters.severity_min
    }

    if (filters.date_from != null) {
        where.push('timestamp >= $date_from')
        params.$date_from = filters.date_from
    }

    if (filters.date_to != null) {
        where.push('timestamp <= $date_to')
        params.$date_to = filters.date_to
    }

    if (filters.q) {
        where.push("(NULLIF(body, 'null') LIKE $q ESCAPE '\\' OR attributes LIKE $q ESCAPE '\\')")
        params.$q = likePattern(filters.q)
    }

    return {
        whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
        params,
    }
}

export function getLogs({ limit = 50, offset = 0, filters = {} as LogFilters } = {}) {
    const { whereSql, params } = buildLogWhere(filters)
    const stmt = db.query(`
        SELECT 
            id, timestamp, observed_timestamp,
            severity_number, severity_text,
            NULLIF(body, 'null') AS body, trace_id, span_id,
            event_name, service_name, scope_name,
            attributes, resource_attributes
        FROM logs
        ${whereSql}
        ORDER BY timestamp DESC
        LIMIT $limit OFFSET $offset
    `)

    return stmt.all({ ...params, $limit: limit, $offset: offset })
}

export function getLogById(id: string) {
    const log = db.query('SELECT * FROM logs WHERE id = $id').get({ $id: id }) as Record<
        string,
        unknown
    > | null
    if (log) {
        if (log.body === 'null') log.body = null
        log.attributes = safeJson(log.attributes, {})
        log.resource_attributes = safeJson(log.resource_attributes, {})
    }
    return log
}

export function getLogCount(filters: Partial<LogFilters> = {}) {
    const { whereSql, params } = buildLogWhere(filters)
    if (!whereSql) {
        return (getLogCountTotalStmt.get() as { log_count: number }).log_count
    }

    const result = db.query(`SELECT COUNT(*) as cnt FROM logs ${whereSql}`).get(params) as {
        cnt: number
    }
    return result.cnt
}

// Metric functions
function runInsertMetric(metric: Metric) {
    insertMetricStmt.run({
        $id: metric.id,
        $timestamp: metric.timestamp,
        $name: metric.name,
        $description: metric.description || null,
        $unit: metric.unit || null,
        $metric_type: metric.metric_type || 'gauge',
        $value_int: metric.value_int != null ? metric.value_int : null,
        $value_double: metric.value_double != null ? metric.value_double : null,
        $histogram_data: metric.histogram_data ? JSON.stringify(metric.histogram_data) : null,
        $service_name: metric.service_name || null,
        $scope_name: metric.scope_name || null,
        $attributes: JSON.stringify(metric.attributes || {}),
        $resource_attributes: JSON.stringify(metric.resource_attributes || {}),
        $aggregation_temporality: metric.aggregation_temporality ?? null,
        $is_monotonic: metric.is_monotonic == null ? null : Number(metric.is_monotonic),
        $start_time_unix_nano: metric.start_time_unix_nano ?? null,
        $time_unix_nano: metric.time_unix_nano ?? null,
        $series_key: metric.series_key ?? null,
    })
}

const insertMetricsTx = db.transaction((records: Metric[]) => {
    for (const metric of records) runInsertMetric(metric)
    return pruneMetrics()
})

export function insertMetrics(records: Metric[]) {
    if (records.length === 0) return
    const evicted = insertMetricsTx(records)
    for (const metric of records) {
        if (!evicted.has(metric.id)) metricSubscriptions.emit(metric)
    }
}

export function insertMetric(metric: Metric) {
    insertMetrics([metric])
}

function buildMetricWhere(filters: Partial<MetricFilters> = {}) {
    const where: string[] = []
    const params: Record<string, string | number> = {}

    if (filters.name) {
        where.push('name = $name')
        params.$name = filters.name
    }

    if (filters.service_name) {
        where.push('service_name = $service_name')
        params.$service_name = filters.service_name
    }

    if (filters.metric_type) {
        where.push('metric_type = $metric_type')
        params.$metric_type = filters.metric_type
    }

    if (filters.date_from != null) {
        where.push('timestamp >= $date_from')
        params.$date_from = filters.date_from
    }

    if (filters.date_to != null) {
        where.push('timestamp <= $date_to')
        params.$date_to = filters.date_to
    }

    return {
        whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
        params,
    }
}

export function getMetrics({ limit = 50, offset = 0, filters = {} as MetricFilters } = {}) {
    const { whereSql, params } = buildMetricWhere(filters)
    const stmt = db.query(`
        SELECT 
            id, timestamp, name, description, unit, metric_type,
            value_int, value_double, histogram_data,
            service_name, scope_name, attributes, resource_attributes,
            aggregation_temporality, is_monotonic, start_time_unix_nano, time_unix_nano
        FROM metrics
        ${whereSql}
        ORDER BY timestamp DESC
        LIMIT $limit OFFSET $offset
    `)

    return stmt.all({ ...params, $limit: limit, $offset: offset })
}

export function getMetricById(id: string) {
    const metric = db.query('SELECT * FROM metrics WHERE id = $id').get({ $id: id }) as Record<
        string,
        unknown
    > | null
    if (metric) {
        metric.attributes = safeJson(metric.attributes, {})
        metric.resource_attributes = safeJson(metric.resource_attributes, {})
        if (metric.histogram_data) {
            metric.histogram_data = safeJson(metric.histogram_data, null)
        }
    }
    return metric
}

export function getMetricCount(filters: Partial<MetricFilters> = {}) {
    const { whereSql, params } = buildMetricWhere(filters)
    if (!whereSql) {
        return (getMetricCountTotalStmt.get() as { metric_count: number }).metric_count
    }

    const result = db.query(`SELECT COUNT(*) as cnt FROM metrics ${whereSql}`).get(params) as {
        cnt: number
    }
    return result.cnt
}

// Compute increments before date filtering so a window uses the preceding sample as its baseline.
// Keeping raw samples also makes late arrivals and retries independent of ingestion order.
const metricValues = `
    WITH cumulative AS (
        SELECT id, LAG(COALESCE(value_double, value_int)) OVER (
            PARTITION BY COALESCE(series_key, id), start_time_unix_nano
            ORDER BY timestamp, LENGTH(time_unix_nano), time_unix_nano, rowid
        ) AS previous_value
        FROM metrics WHERE metric_type = 'sum' AND aggregation_temporality = 2
    ), metric_values AS (
        SELECT metrics.*, CASE
            WHEN aggregation_temporality = 2 AND metric_type = 'sum' THEN
                CASE WHEN previous_value IS NULL
                    OR (is_monotonic = 1 AND COALESCE(value_double, value_int) < previous_value)
                    THEN COALESCE(value_double, value_int)
                    ELSE COALESCE(value_double, value_int) - previous_value END
            ELSE COALESCE(value_double, value_int)
        END AS increment
        FROM metrics LEFT JOIN cumulative ON metrics.id = cumulative.id
    )
`

export function getMetricsSummary(filters: MetricFilters = {}) {
    const { whereSql, params } = buildMetricWhere(filters)
    return db
        .query(
            `${metricValues}
        SELECT name, service_name, metric_type, unit,
            COUNT(*) as data_points,
            MIN(timestamp) as first_seen, MAX(timestamp) as last_seen,
            SUM(CASE WHEN metric_type = 'sum' AND aggregation_temporality = 2
                THEN CASE WHEN value_int IS NOT NULL THEN increment END
                ELSE value_int END) as sum_int,
            AVG(COALESCE(value_double, value_int)) as avg_value,
            SUM(increment) as sum_value
        FROM metric_values
        ${whereSql}
        GROUP BY name, service_name, metric_type, unit
        ORDER BY data_points DESC
    `,
        )
        .all(params)
}

export function getTokenUsage() {
    return db
        .query(
            `${metricValues}
        SELECT 
            service_name,
            COALESCE(
                json_extract(attributes, '$.model'),
                json_extract(attributes, '$."gen_ai.response.model"'),
                json_extract(attributes, '$."gen_ai.request.model"')
            ) as model,
            COALESCE(
                json_extract(attributes, '$.type'),
                json_extract(attributes, '$."gen_ai.token.type"')
            ) as token_type,
            SUM(CASE
                WHEN metric_type = 'sum' THEN increment
                WHEN metric_type = 'histogram' THEN value_double
                ELSE COALESCE(value_double, value_int)
            END) as total_tokens
        FROM metric_values
        WHERE name LIKE '%token%' OR name LIKE '%usage%'
        GROUP BY service_name, model, token_type
    `,
        )
        .all()
}

// Analytics functions
function formatDateLabel(timestamp: number) {
    const date = new Date(timestamp)
    const year = date.getUTCFullYear()
    const month = String(date.getUTCMonth() + 1).padStart(2, '0')
    const day = String(date.getUTCDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

function clampDays(days: number): number {
    if (!Number.isFinite(days) || days <= 0) return 0
    return Math.min(days, MAX_ANALYTICS_DAYS)
}

export function getCostByService({ days = 30 } = {}) {
    const clampedDays = clampDays(days)
    if (clampedDays <= 0) return []
    const fromTs = Date.now() - clampedDays * 24 * 60 * 60 * 1000

    return db
        .query(
            `
        SELECT 
            provider,
            service_name,
            SUM(estimated_cost) as total_cost,
            SUM(total_tokens) as total_tokens,
            SUM(prompt_tokens) as prompt_tokens,
            SUM(completion_tokens) as completion_tokens,
            COUNT(*) as request_count,
            AVG(duration_ms) as avg_duration_ms
        FROM spans
        WHERE timestamp >= $fromTs
        GROUP BY provider, service_name
        ORDER BY total_cost DESC
    `,
        )
        .all({ $fromTs: fromTs })
}

export function getDailyStats({ days = 30 } = {}) {
    const clampedDays = clampDays(days)
    if (clampedDays <= 0) return []

    const now = Date.now()
    const fromTs = now - clampedDays * 24 * 60 * 60 * 1000
    const bucketSize = 24 * 60 * 60 * 1000

    const data = db
        .query(
            `
        SELECT
            CAST(timestamp / $bucketSize AS INTEGER) * $bucketSize as bucket,
            strftime('%Y-%m-%d', timestamp / 1000, 'unixepoch') as date,
            SUM(total_tokens) as tokens,
            SUM(prompt_tokens) as prompt_tokens,
            SUM(completion_tokens) as completion_tokens,
            SUM(estimated_cost) as cost,
            COUNT(*) as request_count
        FROM spans
        WHERE timestamp >= $fromTs
        GROUP BY bucket
        ORDER BY bucket ASC
    `,
        )
        .all({ $bucketSize: bucketSize, $fromTs: fromTs }) as Record<string, unknown>[]

    const dataMap = new Map(data.map((d) => [d.bucket, d]))

    const result = []
    const startBucket = Math.floor(fromTs / bucketSize) * bucketSize
    const endBucket = Math.floor(now / bucketSize) * bucketSize

    for (let bucket = startBucket; bucket <= endBucket; bucket += bucketSize) {
        const existing = dataMap.get(bucket)
        if (existing) {
            result.push(existing)
        } else {
            result.push({
                bucket,
                date: formatDateLabel(bucket),
                tokens: 0,
                prompt_tokens: 0,
                completion_tokens: 0,
                cost: 0,
                request_count: 0,
            })
        }
    }

    return result
}

export function close() {
    db.close()
}

export function getServices() {
    return (
        db
            .query(
                `SELECT service_name FROM spans WHERE service_name IS NOT NULL
        UNION SELECT service_name FROM logs WHERE service_name IS NOT NULL
        UNION SELECT service_name FROM metrics WHERE service_name IS NOT NULL ORDER BY service_name`,
            )
            .all() as { service_name: string }[]
    ).map((row) => row.service_name)
}

const DISTINCT_COLUMNS = {
    logs: ['event_name', 'service_name'],
    metrics: ['name', 'service_name'],
} as const

/** Sorted non-null values of one filterable column (table and column are allowlisted). */
export function getDistinctValues<T extends keyof typeof DISTINCT_COLUMNS>(
    table: T,
    column: (typeof DISTINCT_COLUMNS)[T][number],
): string[] {
    if (!(DISTINCT_COLUMNS[table] as readonly string[]).includes(column))
        throw new Error(`${table}.${column} is not a filterable column`)
    return (
        db
            .query(
                `SELECT DISTINCT ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL ORDER BY ${column}`,
            )
            .all() as { value: string }[]
    ).map((row) => row.value)
}

export interface ModelAggregate {
    model: string
    provider: string | null
    request_count: number
    total_tokens: number
    prompt_tokens: number
    completion_tokens: number
    total_cost: number
    /** Mean duration of LLM spans with a known duration; null when there are none. */
    avg_duration_ms: number | null
}

/**
 * Per-model totals for spans in [from, to]. Serves both the Models view (by request count)
 * and Analytics (by cost).
 */
export function getModelAggregates({
    from = 0,
    to,
    orderBy = 'requests',
}: { from?: number; to?: number; orderBy?: 'requests' | 'cost' } = {}): ModelAggregate[] {
    const order = orderBy === 'cost' ? 'total_cost' : 'request_count'
    return db
        .query(
            `
        SELECT
            model,
            MAX(provider) AS provider,
            COUNT(*) AS request_count,
            COALESCE(SUM(total_tokens), 0) AS total_tokens,
            COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
            COALESCE(SUM(estimated_cost), 0) AS total_cost,
            AVG(CASE WHEN span_type = 'llm' AND duration_ms >= 0 THEN duration_ms END) AS avg_duration_ms
        FROM spans
        WHERE model IS NOT NULL AND timestamp >= $from AND ($to IS NULL OR timestamp <= $to)
        GROUP BY model
        ORDER BY ${order} DESC
    `,
        )
        .all({ $from: from, $to: to ?? null }) as ModelAggregate[]
}
