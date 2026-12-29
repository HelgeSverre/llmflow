import { mkdtempSync, rmSync, mkdirSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { freePort, waitForHealth } from '@llmflow/shared/net'
import { installTarball, listTarball, packTarball, readTarballFile, run } from './pack-helpers'

const TEXT_EXTENSIONS = new Set([
    '.js',
    '.mjs',
    '.cjs',
    '.ts',
    '.mts',
    '.cts',
    '.json',
    '.map',
    '.html',
    '.css',
    '.svg',
    '.txt',
    '.md',
    '.xml',
    '.yml',
    '.yaml',
])

const directory = mkdtempSync(path.join(tmpdir(), 'llmflow-package-'))
const root = path.resolve(import.meta.dir, '..')
const packageRoot = path.join(root, 'apps/server')
let server: ReturnType<typeof Bun.spawn> | undefined
try {
    // bun pm pack is the publish path: it runs prepack and rewrites workspace:/catalog: specifiers.
    const tarballPath = await packTarball(packageRoot, directory)
    const paths = await listTarball(tarballPath, directory)
    for (const required of [
        'package.json',
        'bin/llmflow.js',
        'dist/server.js',
        'dist/public/index.html',
        'dist/licenses/opentelemetry-proto.txt',
    ])
        if (!paths.includes(required)) throw new Error(`Missing packed artifact: ${required}`)
    const allowed = /^(bin\/|dist\/|package\.json$|README\.md$|LICENSE$)/
    const unexpected = paths.filter((file) => !allowed.test(file))
    if (unexpected.length) throw new Error(`Tarball includes unexpected files: ${unexpected}`)
    // Size limits catch accidental bloat (node_modules, fixtures); today ~310 kB packed, ~1.5 MB unpacked.
    const packedBytes = Bun.file(tarballPath).size
    if (packedBytes > 700_000)
        throw new Error(`Tarball is ${packedBytes} bytes; expected under 700 kB`)
    const manifest = await readTarballFile(tarballPath, 'package/package.json', directory)
    const specifier = manifest.match(/"(workspace|catalog):[^"]*"/)
    if (specifier) throw new Error(`Packed manifest keeps a ${specifier[0]} specifier`)
    const consumer = path.join(directory, 'consumer')
    await installTarball(tarballPath, consumer)
    const installed = path.join(consumer, 'node_modules/llmflow')
    let unpackedBytes = 0
    // No build-machine paths may ship: the checkout, the home directory or any /Users/<name>/.
    const leaks = [root, homedir(), /\/Users\/[^/\s"']+\//]
    for (const file of new Bun.Glob('**/*').scanSync({ cwd: installed, dot: true })) {
        const entry = Bun.file(path.join(installed, file))
        unpackedBytes += entry.size
        const ext = path.extname(file).toLowerCase()
        if (!TEXT_EXTENSIONS.has(ext) && path.basename(file) !== 'LICENSE') continue
        const text = await entry.text()
        for (const leak of leaks)
            if (typeof leak === 'string' ? text.includes(leak) : leak.test(text))
                throw new Error(`${file} contains a build-machine path (${leak})`)
    }
    if (unpackedBytes > 3_000_000)
        throw new Error(`Package unpacks to ${unpackedBytes} bytes; expected under 3 MB`)
    const bundle = await Bun.file(path.join(installed, 'dist/server.js')).text()
    if (!bundle.trimEnd().endsWith('//# sourceMappingURL=server.js.map'))
        throw new Error('dist/server.js does not link its source map')
    const cli = path.join(consumer, 'node_modules/.bin/llmflow')
    const dashboardPort = await freePort(),
        proxyPort = await freePort()
    const env = {
        ...process.env,
        DATA_DIR: path.join(directory, 'data'),
        DB_PATH: path.join(directory, 'test.db'),
        DASHBOARD_PORT: String(dashboardPort),
        PROXY_PORT: String(proxyPort),
        BUN_INSTALL_CACHE_DIR: path.join(directory, 'empty-cache'),
        PRICING_URL: 'https://127.0.0.1:1/pricing.json',
        OTLP_EXPORT_ENABLED: 'false',
        OTLP_EXPORT_ENDPOINT: '',
        OTLP_EXPORT_TRACES_ENDPOINT: '',
        OTLP_EXPORT_LOGS_ENDPOINT: '',
        OTLP_EXPORT_METRICS_ENDPOINT: '',
    }
    const noBun = path.join(directory, 'node-only')
    mkdirSync(noBun)
    const node = (await run(['which', 'node'], root)).trim()
    symlinkSync(node, path.join(noBun, 'node'))
    const missing = Bun.spawn([cli], {
        cwd: consumer,
        env: { ...env, PATH: noBun },
        stderr: 'pipe',
        stdout: 'pipe',
    })
    const diagnostic = await new Response(missing.stderr).text()
    if ((await missing.exited) !== 1 || !diagnostic.includes('Bun is required'))
        throw new Error(`Missing-Bun diagnostic failed: ${diagnostic}`)
    if (!(await run([cli, '--help'], consumer, { ...env, PATH: noBun })).includes('Usage:'))
        throw new Error('Help failed')
    if (!(await run([cli, '--version'], consumer, { ...env, PATH: noBun })).includes('llmflow v'))
        throw new Error('Version failed')
    server = Bun.spawn([cli], { cwd: consumer, env, stdout: 'pipe', stderr: 'pipe' })
    const base = `http://127.0.0.1:${dashboardPort}`
    try {
        await waitForHealth(base, 10_000)
    } catch {
        server.kill()
        throw new Error(await new Response(server.stderr as ReadableStream<Uint8Array>).text())
    }
    const health = (await (await fetch(`${base}/api/health`)).json()) as {
        pricing: { source: string; model_count: number }
    }
    if (health.pricing.source !== 'fallback' || health.pricing.model_count < 1)
        throw new Error(`Bundled pricing unavailable: ${JSON.stringify(health.pricing)}`)
    const html = await (await fetch(base)).text()
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)]
    if (!assets.length) throw new Error('Dashboard assets missing')
    for (const [, asset] of assets)
        if (!(await fetch(base + asset)).ok) throw new Error(`Missing ${asset}`)
    if (!(await fetch(`${base}/api/spans`)).ok) throw new Error('Trace API unavailable')
    console.log(
        'Clean tarball, dashboard assets, API, CLI help/version and missing-Bun checks passed',
    )
} finally {
    if (server) {
        server.kill('SIGTERM')
        await server.exited
    }
    rmSync(directory, { recursive: true, force: true })
}
