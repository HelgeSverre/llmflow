// OTLP/HTTP metrics ingestion: sum, gauge and histogram data points become one row each.
import * as db from '@llmflow/db'
import { extractAttributes, serviceName } from './attributes'
import { nanoToMs } from './timestamps'
import type {
    Attributes,
    HistogramDataPoint,
    IngestResult,
    Metric,
    MetricsRequest,
    NumberDataPoint,
    Scope,
} from './types'

type MetricRow = Parameters<typeof db.insertMetric>[0]

function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
        )
    return value
}

function nanoString(value: string | number | undefined) {
    return nanoToMs(value) === null ? null : BigInt(value!).toString()
}

function parseSafeInt(value: string | number | undefined): number | null {
    if (value === undefined || value === null || value === '') return null
    const parsed = parseInt(String(value), 10)
    return Number.isFinite(parsed) ? parsed : null
}

function numberValue(dp: NumberDataPoint) {
    if (dp.asInt !== undefined) return { value_int: parseSafeInt(dp.asInt), value_double: null }
    if (dp.asDouble !== undefined) {
        return {
            value_int: null,
            value_double:
                typeof dp.asDouble === 'number' && Number.isFinite(dp.asDouble)
                    ? dp.asDouble
                    : null,
        }
    }
    if (typeof dp.value === 'number' && Number.isFinite(dp.value)) {
        return Number.isInteger(dp.value)
            ? { value_int: dp.value, value_double: null }
            : { value_int: null, value_double: dp.value }
    }
    return { value_int: null, value_double: null }
}

function metricRow(
    metric: Metric,
    type: 'sum' | 'gauge' | 'histogram',
    dp: { attributes?: NumberDataPoint['attributes']; timeUnixNano?: string | number },
    attrs: Attributes,
    resourceAttrs: Attributes,
    scope: Scope,
    fields: Partial<MetricRow>,
): MetricRow {
    if (!metric.name) throw new Error('Metric is missing a valid name')
    return {
        id: crypto.randomUUID(),
        timestamp: nanoToMs(dp.timeUnixNano) ?? Date.now(),
        name: metric.name,
        description: metric.description || null,
        unit: metric.unit || null,
        metric_type: type,
        histogram_data: null,
        service_name: serviceName(resourceAttrs),
        scope_name: scope.name || null,
        attributes: attrs,
        resource_attributes: resourceAttrs,
        ...fields,
    }
}

function buildSumRow(
    metric: Metric,
    dp: NumberDataPoint,
    resourceAttrs: Attributes,
    scope: Scope,
): MetricRow {
    const sum = metric.sum!
    const attrs = extractAttributes(dp.attributes)
    return metricRow(metric, 'sum', dp, attrs, resourceAttrs, scope, {
        aggregation_temporality: sum.aggregationTemporality ?? 0,
        is_monotonic: sum.isMonotonic ?? false,
        start_time_unix_nano: nanoString(dp.startTimeUnixNano),
        time_unix_nano: nanoString(dp.timeUnixNano),
        series_key: JSON.stringify(
            canonical({
                name: metric.name,
                unit: metric.unit || '',
                resource: resourceAttrs,
                scope: {
                    name: scope.name || '',
                    version: scope.version || '',
                    attributes: extractAttributes(scope.attributes),
                },
                attributes: attrs,
            }),
        ),
        ...numberValue(dp),
    })
}

function buildGaugeRow(
    metric: Metric,
    dp: NumberDataPoint,
    resourceAttrs: Attributes,
    scope: Scope,
): MetricRow {
    return metricRow(
        metric,
        'gauge',
        dp,
        extractAttributes(dp.attributes),
        resourceAttrs,
        scope,
        numberValue(dp),
    )
}

function buildHistogramRow(
    metric: Metric,
    dp: HistogramDataPoint,
    resourceAttrs: Attributes,
    scope: Scope,
): MetricRow {
    const histogram = {
        count: parseSafeInt(dp.count) ?? 0,
        sum: typeof dp.sum === 'number' && Number.isFinite(dp.sum) ? dp.sum : 0,
        min: dp.min,
        max: dp.max,
        bucketCounts: dp.bucketCounts?.map((c) => parseSafeInt(c) ?? 0) || [],
        explicitBounds: dp.explicitBounds || [],
    }
    return metricRow(
        metric,
        'histogram',
        dp,
        extractAttributes(dp.attributes),
        resourceAttrs,
        scope,
        {
            value_int: histogram.count,
            value_double: histogram.sum,
            histogram_data: histogram,
        },
    )
}

export function processOtlpMetrics(body: MetricsRequest): IngestResult {
    const results: IngestResult = { accepted: 0, rejected: 0, errors: [] }
    const batch: MetricRow[] = []

    const collect = <T>(dataPoints: T[] | undefined, build: (dp: T) => MetricRow) => {
        for (const dp of dataPoints || []) {
            try {
                batch.push(build(dp))
            } catch (error) {
                results.rejected++
                results.errors.push((error as Error).message)
            }
        }
    }

    for (const resourceMetric of body?.resourceMetrics || []) {
        const resourceAttrs = extractAttributes(resourceMetric.resource?.attributes)
        for (const scopeMetric of resourceMetric.scopeMetrics || []) {
            const scope = scopeMetric.scope || {}
            for (const metric of scopeMetric.metrics || []) {
                try {
                    if (!metric || typeof metric !== 'object') {
                        throw new Error('Invalid metric')
                    }
                    // Summary and other metric types are not stored.
                    if (metric.sum) {
                        collect(metric.sum.dataPoints, (dp) =>
                            buildSumRow(metric, dp, resourceAttrs, scope),
                        )
                    } else if (metric.gauge) {
                        collect(metric.gauge.dataPoints, (dp) =>
                            buildGaugeRow(metric, dp, resourceAttrs, scope),
                        )
                    } else if (metric.histogram) {
                        collect(metric.histogram.dataPoints, (dp) =>
                            buildHistogramRow(metric, dp, resourceAttrs, scope),
                        )
                    }
                } catch (error) {
                    results.rejected++
                    results.errors.push((error as Error).message)
                }
            }
        }
    }

    if (batch.length > 0) {
        try {
            db.insertMetrics(batch)
            results.accepted += batch.length
        } catch {
            for (const row of batch) {
                try {
                    db.insertMetric(row)
                    results.accepted++
                } catch (error) {
                    results.rejected++
                    results.errors.push((error as Error).message)
                }
            }
        }
    }

    return results
}
