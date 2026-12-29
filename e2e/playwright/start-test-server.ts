// Seeds an isolated database and starts the Bun server for Playwright.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { seedDatabase } from './seed-data'

const ownsTempDir = !process.env.DATA_DIR
const TEST_DATA_DIR =
    process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'llmflow-playwright-'))
const TEST_DB_PATH = process.env.DB_PATH || path.join(TEST_DATA_DIR, 'e2e.db')

process.env.DATA_DIR = TEST_DATA_DIR
process.env.DB_PATH = TEST_DB_PATH
process.env.DASHBOARD_HOST ||= '127.0.0.1'
process.env.PROXY_HOST ||= '127.0.0.1'
process.env.DASHBOARD_PORT ??= '0'
process.env.PROXY_PORT ??= '0'
process.env.PRICING_URL ||= 'http://127.0.0.1:1/no'
process.env.OTLP_EXPORT_ENABLED ||= 'false'
process.env.OTLP_EXPORT_ENDPOINT ??= ''
process.env.OTLP_EXPORT_TRACES_ENDPOINT ??= ''
process.env.OTLP_EXPORT_LOGS_ENDPOINT ??= ''
process.env.OTLP_EXPORT_METRICS_ENDPOINT ??= ''
process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??= ''

console.log('Starting test server with:')
console.log('  DATA_DIR:', process.env.DATA_DIR)
console.log('  DB_PATH:', process.env.DB_PATH)

const replayProvider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
        const body = await request.json()
        if (body.model !== 'replay-fixture')
            return Response.json({ error: 'Unexpected fixture model' }, { status: 400 })
        return new Response(
            'data: {"model":"replay-fixture","choices":[{"delta":{"content":"Local replay result"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
        )
    },
})
process.env.OLLAMA_HOST = '127.0.0.1'
process.env.OLLAMA_PORT = String(replayProvider.port)

let server: ChildProcess | undefined
const cleanup = () => {
    replayProvider.stop(true)
    if (ownsTempDir) fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true })
}
const forward = (sig: NodeJS.Signals) => () => {
    if (server) server.kill(sig)
    else {
        cleanup()
        process.exit(0)
    }
}
process.on('SIGTERM', forward('SIGTERM'))
process.on('SIGINT', forward('SIGINT'))

// Seed the database in this process, then close the handle so the
// server child process gets a clean SQLite connection. @llmflow/db reads
// DATA_DIR/DB_PATH on import, so it is imported after they are set.
const db = await import('@llmflow/db')
seedDatabase(db)
db.insertSpan({
    id: 'replay-browser-fixture',
    timestamp: Date.now() - 60000,
    provider: 'ollama',
    model: 'replay-fixture',
    span_name: 'Replay browser fixture',
    request_method: 'POST',
    request_path: '/ollama/v1/chat/completions',
    request_body: {
        model: 'replay-fixture',
        stream: true,
        messages: [{ role: 'user', content: 'replay browser request' }],
    },
})
db.close()
console.log('✓ Database seeded with test data')

// Exercise the same bundle and static assets shipped through npm and Docker.
const serverEntry = path.join(
    path.dirname(Bun.resolveSync('llmflow/package.json', import.meta.dir)),
    'dist/server.js',
)

server = spawn('bun', [serverEntry], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: process.env,
})

let stdoutBuffer = ''
let announced = false
server.stdout?.on('data', (chunk: Buffer) => {
    process.stdout.write(chunk)
    if (announced) return
    stdoutBuffer += chunk.toString()
    // eslint-disable-next-line no-control-regex
    const clean = stdoutBuffer.replace(/\x1b\[[0-9;]*m/g, '')
    const match = clean.match(/Dashboard:\s+(https?:\/\/[^\s]+)/)
    if (match) {
        announced = true
        const origin = match[1].replace(/\/$/, '')
        process.stdout.write(`LLMFLOW_E2E_READY=${origin}\n`)
    }
})

server.on('exit', (code, signal) => {
    cleanup()
    process.exit(code ?? (signal ? 1 : 0))
})
