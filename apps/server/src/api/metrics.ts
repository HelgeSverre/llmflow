import * as db from '@llmflow/db'
import { notFound, page, queryFilters, type Route } from './router'

// Exact paths come before the /api/metrics/:id pattern.
export const metricRoutes: Route[] = [
    [
        'GET',
        '/api/metrics',
        (_req, url) => {
            const filters = queryFilters<db.MetricFilters>(url, {
                name: 'text',
                service_name: 'text',
                metric_type: 'text',
                date_from: 'number',
                date_to: 'number',
            })
            if (!filters.ok) return filters.response
            if (url.searchParams.get('aggregation') === 'summary')
                return Response.json({ summary: db.getMetricsSummary(filters.value) })
            const paging = page(url)
            if (!paging.ok) return paging.response
            return Response.json({
                metrics: db.getMetrics({
                    limit: paging.limit,
                    offset: paging.offset,
                    filters: filters.value,
                }),
                total: db.getMetricCount(filters.value),
            })
        },
    ],
    ['GET', '/api/metrics/tokens', () => Response.json({ usage: db.getTokenUsage() })],
    [
        'GET',
        '/api/metrics/filters',
        () =>
            Response.json({
                names: db.getDistinctValues('metrics', 'name'),
                services: db.getDistinctValues('metrics', 'service_name'),
            }),
    ],
    [
        'GET',
        /^\/api\/metrics\/([^/]+)$/,
        (_req, _url, [id]) => {
            const metric = db.getMetricById(id!)
            return metric ? Response.json(metric) : notFound('Metric')
        },
    ],
]
