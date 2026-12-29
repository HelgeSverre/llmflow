import { createHash } from 'node:crypto'

const HEX_RE = /^[0-9a-f]+$/

// OTLP/JSON carries IDs as hex, LLMFlow's own IDs are UUIDs; both are stored as bare lowercase hex.
export function normalizeId(id: string | null | undefined): string | null {
    if (!id) return null
    const clean = id.trim().replace(/-/g, '').toLowerCase()
    return clean || null
}

// OTLP export needs exact-width IDs: 32 hex chars for traces, 16 for spans.
// Custom non-hex IDs (e.g. from the SDK) are deterministically hashed so hex encoding never truncates.
export function fixedWidthId(id: string | null | undefined, width: 32 | 16): string {
    const clean = normalizeId(id)
    if (!clean) return '0'.repeat(width)
    if (!HEX_RE.test(clean)) {
        return createHash('sha256').update(id!).digest('hex').slice(0, width)
    }
    return clean.length >= width ? clean.slice(0, width) : clean.padStart(width, '0')
}

// OTLP/protobuf decodes bytes fields as base64 strings.
export function base64IdToHex(id: string): string {
    return Buffer.from(id, 'base64').toString('hex')
}
