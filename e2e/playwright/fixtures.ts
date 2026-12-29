import { test as base, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(dir, '../..')

export const CAPTURE_EVIDENCE = process.env.CAPTURE_EVIDENCE === '1'

interface WorkerFixtures {
    workerServerUrl: string
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`${baseUrl}/api/health`)
            if (response.ok) return
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`${baseUrl} did not become healthy within ${timeoutMs}ms`)
}

async function startWorkerServer(): Promise<{ url: string; stop: () => Promise<void> }> {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmflow-playwright-'))
    const dbPath = path.join(tempDir, 'e2e.db')
    let output = ''

    const child: ChildProcess = spawn('bun', [path.join(dir, 'start-test-server.ts')], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            DATA_DIR: tempDir,
            DB_PATH: dbPath,
            DASHBOARD_HOST: '127.0.0.1',
            PROXY_HOST: '127.0.0.1',
            DASHBOARD_PORT: '0',
            PROXY_PORT: '0',
            PRICING_URL: 'http://127.0.0.1:1/no',
            OTLP_EXPORT_ENABLED: 'false',
            OTLP_EXPORT_ENDPOINT: '',
            OTLP_EXPORT_TRACES_ENDPOINT: '',
            OTLP_EXPORT_LOGS_ENDPOINT: '',
            OTLP_EXPORT_METRICS_ENDPOINT: '',
            OTEL_EXPORTER_OTLP_ENDPOINT: '',
        },
    })

    const stop = async () => {
        try {
            if (child.exitCode === null && !child.signalCode) {
                const exited = new Promise<void>((resolve) => {
                    child.once('exit', () => resolve())
                })
                child.kill('SIGTERM')
                const killTimer = setTimeout(() => {
                    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
                }, 5000)
                await exited
                clearTimeout(killTimer)
            }
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true })
        }
    }

    try {
        const url = await new Promise<string>((resolve, reject) => {
            let settled = false
            const timeout = setTimeout(() => {
                if (settled) return
                settled = true
                reject(new Error(`Test server did not start in time:\n${output}`))
            }, 30_000)

            const onStdout = (chunk: Buffer) => {
                output += chunk.toString()
                const match = output.match(/^LLMFLOW_E2E_READY=(https?:\/\/\S+)$/m)
                if (match && !settled) {
                    settled = true
                    clearTimeout(timeout)
                    resolve(match[1])
                }
            }

            child.stdout?.on('data', onStdout)
            child.stderr?.on('data', (chunk: Buffer) => {
                output += chunk.toString()
            })
            child.once('error', (error) => {
                if (settled) return
                settled = true
                clearTimeout(timeout)
                reject(error)
            })
            child.once('exit', (code, signal) => {
                if (settled) return
                settled = true
                clearTimeout(timeout)
                reject(
                    new Error(
                        `Test server exited before becoming ready (code=${code}, signal=${signal}):\n${output}`,
                    ),
                )
            })
        })

        await waitForHealth(url)
        return { url, stop }
    } catch (error) {
        await stop()
        throw error
    }
}

export const test = base.extend<object, WorkerFixtures>({
    workerServerUrl: [
        // oxlint-disable-next-line no-empty-pattern
        async ({}, use) => {
            const server = await startWorkerServer()
            try {
                await use(server.url)
            } finally {
                await server.stop()
            }
        },
        { scope: 'worker' },
    ],
    baseURL: async ({ workerServerUrl }, use) => {
        await use(workerServerUrl)
    },
})

export async function captureEvidence(
    page: Page,
    name: string,
    options?: Omit<NonNullable<Parameters<Page['screenshot']>[0]>, 'path'>,
): Promise<void> {
    if (!CAPTURE_EVIDENCE) return
    await page.screenshot({ ...options, path: test.info().outputPath(name) })
}

export { expect }
export type { APIRequestContext, Page, TestInfo } from '@playwright/test'
