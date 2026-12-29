// Pushes new spans, logs, metrics and throttled stats to connected dashboard WebSockets.
import * as db from '@llmflow/db'

type Client = { send: (data: string) => void }

const clients = new Set<Client>()
const STATS_THROTTLE_MS = 1000
let lastStatsUpdate = 0
let statsTimer: ReturnType<typeof setTimeout> | null = null

export function addLiveClient(client: Client) {
    clients.add(client)
    client.send(JSON.stringify({ type: 'hello', time: Date.now() }))
}

export function removeLiveClient(client: Client) {
    clients.delete(client)
    if (clients.size === 0 && statsTimer) {
        clearTimeout(statsTimer)
        statsTimer = null
    }
}

function broadcast(data: unknown) {
    if (clients.size === 0) return
    const message = JSON.stringify(data)
    for (const client of clients) {
        try {
            client.send(message)
        } catch {
            clients.delete(client)
        }
    }
}

function emitStats() {
    if (clients.size === 0) return
    lastStatsUpdate = Date.now()
    broadcast({ type: 'stats_update', payload: db.getStats() })
}

function scheduleStatsUpdate() {
    if (clients.size === 0) return
    const elapsed = Date.now() - lastStatsUpdate
    if (elapsed >= STATS_THROTTLE_MS) {
        if (statsTimer) {
            clearTimeout(statsTimer)
            statsTimer = null
        }
        emitStats()
        return
    }
    if (statsTimer) return
    statsTimer = setTimeout(() => {
        statsTimer = null
        emitStats()
    }, STATS_THROTTLE_MS - elapsed)
    statsTimer.unref?.()
}

db.subscribeSpans((record) => {
    if (clients.size === 0) return
    const trace = db.spanSummary(record)
    broadcast({ type: 'new_span', payload: trace })
    if (!trace.parent_id) broadcast({ type: 'new_trace', payload: trace })
    scheduleStatsUpdate()
})

db.subscribeLogs((record) => {
    if (clients.size === 0) return
    broadcast({ type: 'new_log', payload: db.logSummary(record) })
})

db.subscribeMetrics((record) => {
    if (clients.size === 0) return
    broadcast({ type: 'new_metric', payload: db.metricSummary(record) })
})
