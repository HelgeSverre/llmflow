// Health, headline stats, services, per-model summaries and the analytics view.
import * as db from '@llmflow/db'
import { getPricingStatus } from '@llmflow/pricing'
import { DEFAULT_SERVICE_NAME } from '@llmflow/shared/config'
import { MAX_DAYS, parseIntParam, parseNumberParam, type Route } from './router'

// The dashboard charts break on null labels.
const orUnknown = (rows: unknown[], keys: string[]) =>
    (rows as Record<string, unknown>[]).map((row) => ({
        ...row,
        ...Object.fromEntries(keys.map((key) => [key, row[key] || 'unknown'])),
    }))

const DAY_MS = 24 * 60 * 60 * 1000

export const overviewRoutes: Route[] = [
    [
        'GET',
        '/api/health',
        () => Response.json({ status: 'ok', timestamp: Date.now(), pricing: getPricingStatus() }),
    ],
    ['GET', '/api/stats', () => Response.json(db.getStats())],
    ['GET', '/api/services', () => Response.json(db.getServices())],
    [
        'GET',
        '/api/models',
        (_req, url) => {
            const from = parseNumberParam(url, 'date_from')
            if (!from.ok) return from.response
            const to = parseNumberParam(url, 'date_to')
            if (!to.ok) return to.response
            return Response.json(
                db
                    .getModelAggregates({
                        from: from.value ?? 0,
                        to: to.value,
                    })
                    .map(({ provider: _provider, ...model }) => model),
            )
        },
    ],
    [
        'GET',
        '/api/analytics',
        (_req, url) => {
            const parsedDays = parseIntParam(url, 'days', {
                defaultValue: 30,
                min: 0,
                max: MAX_DAYS,
            })
            if (!parsedDays.ok) return parsedDays.response
            const days = parsedDays.value
            return Response.json({
                daily: db.getDailyStats({ days }),
                by_service: orUnknown(db.getCostByService({ days }), ['provider']).map((row) => ({
                    ...row,
                    service_name:
                        (row as { service_name?: string }).service_name || DEFAULT_SERVICE_NAME,
                })),
                by_model: orUnknown(
                    db
                        .getModelAggregates({ from: Date.now() - days * DAY_MS, orderBy: 'cost' })
                        .map(({ avg_duration_ms: _latency, ...model }) => model),
                    ['model', 'provider'],
                ),
                days,
            })
        },
    ],
]
