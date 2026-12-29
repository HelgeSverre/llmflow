// OTLP/HTTP logs ingestion: AI CLI tools (Claude Code, Codex, Gemini CLI) emit their events as logs.
import * as db from '@llmflow/db'
import { extractAnyValue, extractAttributes, serviceName } from './attributes'
import { normalizeId } from './ids'
import { nanoToMs } from './timestamps'
import type { Attributes, IngestResult, LogsRequest } from './types'

function extractEventName(attrs: Attributes) {
    return (attrs['event.name'] ||
        attrs['log.event.name'] ||
        attrs['name'] ||
        attrs['event_name'] ||
        null) as string | null
}

const SEVERITY_TEXT = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']

// https://opentelemetry.io/docs/specs/otel/logs/data-model/#field-severitynumber
function severityText(severityNumber: number | undefined, provided: string | undefined) {
    if (provided) return provided
    if (!severityNumber) return null
    if (!Number.isInteger(severityNumber)) return 'UNSPECIFIED'
    return SEVERITY_TEXT[Math.floor((severityNumber - 1) / 4)] ?? 'UNSPECIFIED'
}

export function processOtlpLogs(body: LogsRequest): IngestResult {
    const results: IngestResult = { accepted: 0, rejected: 0, errors: [] }
    const batch: db.Log[] = []

    for (const resourceLog of body?.resourceLogs || []) {
        const resourceAttrs = extractAttributes(resourceLog.resource?.attributes)
        for (const scopeLog of resourceLog.scopeLogs || []) {
            const scope = scopeLog.scope || {}
            for (const record of scopeLog.logRecords || []) {
                try {
                    const attrs = extractAttributes(record.attributes)
                    batch.push({
                        id: crypto.randomUUID(),
                        timestamp:
                            nanoToMs(record.timeUnixNano) ??
                            nanoToMs(record.observedTimeUnixNano) ??
                            Date.now(),
                        observed_timestamp: nanoToMs(record.observedTimeUnixNano),
                        severity_number: record.severityNumber || null,
                        severity_text: severityText(record.severityNumber, record.severityText),
                        body: extractAnyValue(record.body, { intAsString: true }),
                        trace_id: normalizeId(record.traceId),
                        span_id: normalizeId(record.spanId),
                        event_name: extractEventName(attrs),
                        service_name: serviceName(resourceAttrs),
                        scope_name: scope.name || null,
                        attributes: attrs,
                        resource_attributes: resourceAttrs,
                    })
                } catch (error) {
                    results.rejected++
                    results.errors.push((error as Error).message)
                }
            }
        }
    }

    if (batch.length > 0) {
        try {
            db.insertLogs(batch)
            results.accepted += batch.length
        } catch {
            for (const log of batch) {
                try {
                    db.insertLog(log)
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
