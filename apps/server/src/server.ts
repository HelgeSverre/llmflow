// Wires the two listeners: the dashboard (UI, JSON API, OTLP receiver, WebSocket) and the LLM proxy.
import * as db from '@llmflow/db'
import { getConfig as getExportConfig, initExportHooks } from '@llmflow/otlp/export'
import { log } from '@llmflow/shared/logger'
import { config } from '@llmflow/shared/config'
import { handleApiRoute } from './api'
import { addLiveClient, removeLiveClient } from './live'
import { handleOtlpRoute, isOtlpPath } from './otlp-routes'
import { createProxyServer } from './proxy-server'
import { serveStatic } from './static'
import { trustedWebSocketOrigin } from './websocket-origin'

export function startDashboardServer(
    port = config.dashboardPort,
    allowedOrigins: () => string[] = () => [],
) {
    const host = config.dashboardHost
    return Bun.serve({
        hostname: host,
        port,
        websocket: {
            open: addLiveClient,
            message() {},
            close: removeLiveClient,
        },
        async fetch(req, server) {
            const url = new URL(req.url)
            if (url.pathname === '/ws') {
                if (!trustedWebSocketOrigin(req, host, server.port!, allowedOrigins()))
                    return new Response('Untrusted WebSocket origin', { status: 403 })
                if (server.upgrade(req)) return undefined
                return new Response('WebSocket upgrade failed', { status: 400 })
            }
            if (url.pathname.startsWith('/api/')) return handleApiRoute(req, url)
            if (isOtlpPath(url.pathname)) return handleOtlpRoute(req, url)
            return serveStatic(url.pathname)
        },
    })
}

export function startProxyServer(port = config.proxyPort) {
    return createProxyServer(config.proxyHost, port)
}

// Only direct execution (`bun src/server.ts`) starts listeners; importing this module does not.
function main() {
    const stopExport = initExportHooks(db)
    if (getExportConfig().enabled) log.info('OTLP export enabled')

    const dashboard = startDashboardServer()
    const proxy = startProxyServer()

    let stopping = false
    let stoppingAt = 0
    let firstSignal: NodeJS.Signals | null = null
    const shutdown = async (signal: NodeJS.Signals) => {
        if (stopping) {
            // Ignore a duplicate SIGINT arriving immediately (e.g. TTY process group + launcher).
            if (signal === 'SIGINT' && firstSignal === 'SIGINT' && Date.now() - stoppingAt < 500)
                return
            process.exit(0)
        }
        stopping = true
        stoppingAt = Date.now()
        firstSignal = signal
        const deadline = setTimeout(() => process.exit(0), 5000)
        try {
            await Promise.all([dashboard.stop(), proxy.stop()])
            // Unsubscribes the exporter and flushes whatever is still queued.
            await stopExport()
        } catch (error) {
            log.error('Shutdown flush failed', error)
        } finally {
            try {
                db.close()
            } catch {
                /* Ignore if already closed. */
            }
            clearTimeout(deadline)
            process.exit(0)
        }
    }
    process.on('SIGINT', () => void shutdown('SIGINT'))
    process.on('SIGTERM', () => void shutdown('SIGTERM'))

    log.info(`Dashboard: ${dashboard.url}`)
    log.info(`Proxy:     ${proxy.url}`)
}

if (import.meta.main) main()
