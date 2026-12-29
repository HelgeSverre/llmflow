import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const stateDir = mkdtempSync(path.join(tmpdir(), 'llmflow-dev-runtime-'))
process.env.LLMFLOW_DEV_STATE_DIR = stateDir
const devRuntime = await import('./index')

afterAll(() => {
    rmSync(stateDir, { recursive: true, force: true })
})

test('frontendOrigins normalizes port 80 without trailing colons', () => {
    const cleanup = devRuntime.publish({ kind: 'frontend', url: 'http://localhost:80' })
    try {
        const origins = devRuntime.frontendOrigins()
        expect(origins).toContain('http://localhost')
        expect(origins).toContain('http://127.0.0.1')
        expect(origins).toContain('http://[::1]')
        for (const origin of origins) {
            expect(origin.endsWith(':')).toBe(false)
            expect(new URL(origin).origin).toBe(origin)
        }
    } finally {
        cleanup()
    }
})

test('frontendOrigins expands loopback hosts for non-default ports', () => {
    const cleanup = devRuntime.publish({ kind: 'frontend', url: 'http://127.0.0.1:5173' })
    try {
        const origins = devRuntime.frontendOrigins()
        expect(origins).toContain('http://127.0.0.1:5173')
        expect(origins).toContain('http://localhost:5173')
        expect(origins).toContain('http://[::1]:5173')
    } finally {
        cleanup()
    }
})
