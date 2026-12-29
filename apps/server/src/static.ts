import fs from 'node:fs'
import path from 'node:path'

declare const LLMFLOW_BUNDLE_DIR: string

// The bundle serves its adjacent assets; source mode uses the dashboard workspace build.
const publicDir = path.resolve(
    typeof LLMFLOW_BUNDLE_DIR !== 'undefined'
        ? path.join(LLMFLOW_BUNDLE_DIR, 'public')
        : path.join(
              path.dirname(Bun.resolveSync('@llmflow/dashboard/package.json', import.meta.dir)),
              'dist',
          ),
)

export function serveStatic(pathname: string): Response {
    let decoded: string
    try {
        decoded = decodeURIComponent(pathname)
    } catch {
        return new Response('Not Found', { status: 404 })
    }
    if (decoded.includes('\0')) return new Response('Not Found', { status: 404 })
    const normalized =
        decoded === '/' ? '/index.html' : decoded.startsWith('/') ? decoded : `/${decoded}`
    const fullPath = path.resolve(publicDir, '.' + normalized)
    if (fullPath !== publicDir && !fullPath.startsWith(publicDir + path.sep))
        return new Response('Not Found', { status: 404 })
    try {
        if (!fs.statSync(fullPath).isFile()) return new Response('Not Found', { status: 404 })
        return new Response(Bun.file(fullPath))
    } catch {
        return new Response('Not Found', { status: 404 })
    }
}
