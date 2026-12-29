import * as db from '@llmflow/db'
import { notFound, page, queryFilters, type Route } from './router'

export const logRoutes: Route[] = [
    [
        'GET',
        '/api/logs',
        (_req, url) => {
            const filters = queryFilters<db.LogFilters>(url, {
                service_name: 'text',
                event_name: 'text',
                trace_id: 'text',
                severity_min: 'number',
                date_from: 'number',
                date_to: 'number',
                q: 'text',
            })
            if (!filters.ok) return filters.response
            const paging = page(url)
            if (!paging.ok) return paging.response
            return Response.json({
                logs: db.getLogs({
                    limit: paging.limit,
                    offset: paging.offset,
                    filters: filters.value,
                }),
                total: db.getLogCount(filters.value),
            })
        },
    ],
    [
        'GET',
        '/api/logs/filters',
        () =>
            Response.json({
                services: db.getDistinctValues('logs', 'service_name'),
                event_names: db.getDistinctValues('logs', 'event_name'),
            }),
    ],
    [
        'GET',
        /^\/api\/logs\/([^/]+)$/,
        (_req, _url, [id]) => {
            const record = db.getLogById(id!)
            return record ? Response.json(record) : notFound('Log')
        },
    ],
]
