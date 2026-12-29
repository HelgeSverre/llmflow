import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export default function globalSetup() {
    // Runs once before workers start; apps/server/scripts/build.ts honors LLMFLOW_REUSE_BUILD=1.
    execFileSync('bun', ['run', 'build'], {
        cwd: root,
        stdio: 'inherit',
        env: process.env,
    })
}
