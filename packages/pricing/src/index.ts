import { config } from '@llmflow/shared/config'
import { log } from '@llmflow/shared/logger'
import bundled from '../pricing.fallback.json' with { type: 'json' }

export type ModelPricing = {
    input_cost_per_token?: number
    output_cost_per_token?: number
}

export type PricingFallback = {
    generated_at: string
    source: string
    models: Record<string, ModelPricing>
}

export type PricingStatus = {
    source: 'litellm' | 'fallback' | 'unknown'
    last_updated: number | null
    model_count: number
    upstream_url: string
}

const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000

const PROVIDER_PREFIXES = [
    '',
    'openai/',
    'azure/',
    'gemini/',
    'openrouter/',
    'perplexity/',
    'mistral/',
    'together_ai/',
    'groq/',
    'anthropic/',
    'cohere/',
]

const STRIP_PREFIXES = [
    'openai/',
    'anthropic/',
    'google/',
    'azure/',
    'together/',
    'together_ai/',
    'gemini/',
    'openrouter/',
    'perplexity/',
    'mistral/',
    'groq/',
    'cohere/',
]

const VERSION_SUFFIX =
    /-(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4}|\d{2}-\d{4}|\d{2}-\d{2}|\d{8}|\d{4}|\d{3}|v\d+(?::\d+)?|latest|preview|exp|experimental|beta|alpha)$/

const TIER_SEGMENTS = new Set([
    'mini',
    'nano',
    'micro',
    'lite',
    'flash',
    'pro',
    'ultra',
    'turbo',
    'haiku',
    'sonnet',
    'opus',
    'instant',
    'small',
    'medium',
    'large',
    'codex',
    'audio',
    'search',
    'vision',
    'image',
    'tts',
    'realtime',
    'reasoning',
])

const fallback = bundled as PricingFallback

let pricingData: Record<string, ModelPricing> = {}
let lastUpdated: number | null = null
let pricingSource: PricingStatus['source'] = 'unknown'

function extractPricingMap(raw: unknown): Record<string, ModelPricing> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const result: Record<string, ModelPricing> = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue
        const entry = value as Record<string, unknown>
        const input =
            typeof entry.input_cost_per_token === 'number' &&
            Number.isFinite(entry.input_cost_per_token)
                ? entry.input_cost_per_token
                : undefined
        const output =
            typeof entry.output_cost_per_token === 'number' &&
            Number.isFinite(entry.output_cost_per_token)
                ? entry.output_cost_per_token
                : undefined
        if (input === undefined && output === undefined) continue
        const slim: ModelPricing = {}
        if (input !== undefined) slim.input_cost_per_token = input
        if (output !== undefined) slim.output_cost_per_token = output
        result[key.toLowerCase()] = slim
    }
    return Object.keys(result).length > 0 ? result : null
}

function loadFallbackPricing() {
    pricingData = extractPricingMap(fallback.models) ?? {}
    pricingSource = 'fallback'
    // The generation time, not the file mtime: an install or checkout must not look fresh.
    lastUpdated = Date.parse(fallback.generated_at)
}

export async function loadPricing() {
    try {
        const response = await fetch(config.pricingUrl, {
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const parsed = extractPricingMap(await response.json())
        if (!parsed) throw new Error('Invalid pricing payload')
        pricingData = parsed
        lastUpdated = Date.now()
        pricingSource = 'litellm'
        log.debug(`[pricing] Loaded ${Object.keys(pricingData).length} models`)
    } catch (error) {
        log.debug(`[pricing] Using ${pricingSource} pricing: ${(error as Error).message}`)
    }
}

function modelCandidates(model: string): string[] {
    const raw = model.toLowerCase().trim()
    if (!raw) return []
    const candidates: string[] = [raw]
    let current = raw
    while (true) {
        const matched = STRIP_PREFIXES.find((prefix) => current.startsWith(prefix))
        if (!matched) break
        current = current.slice(matched.length)
        if (!current) break
        candidates.push(current)
    }
    return candidates
}

function lookupExact(candidate: string): ModelPricing | null {
    if (!candidate) return null
    for (const prefix of PROVIDER_PREFIXES) {
        const pricing = pricingData[prefix + candidate]
        if (pricing) return pricing
    }
    return null
}

function findModelPricing(modelName: string | null | undefined): ModelPricing | null {
    if (!modelName) return null
    const candidates = modelCandidates(modelName)
    if (!candidates.length) return null

    // Pass 1: exact match across all bundled provider prefixes.
    for (const candidate of candidates) {
        const exact = lookupExact(candidate)
        if (exact) return exact
    }

    // Pass 2: iteratively strip trailing snapshot/date/version suffixes.
    const strippedCandidates: string[] = []
    for (const candidate of candidates) {
        let probe = candidate
        while (VERSION_SUFFIX.test(probe)) {
            const next = probe.replace(VERSION_SUFFIX, '')
            if (!next || next === probe || next.endsWith('/')) break
            probe = next
            const match = lookupExact(probe)
            if (match) return match
        }
        strippedCandidates.push(probe)
    }

    // Pass 3: longest hyphen-boundary base match without crossing model tier boundaries.
    for (const candidate of strippedCandidates) {
        let probe = candidate
        while (true) {
            const sep = probe.lastIndexOf('-')
            if (sep <= 0) break
            const segment = probe.slice(sep + 1)
            if (TIER_SEGMENTS.has(segment)) break
            probe = probe.slice(0, sep)
            if (probe.length < 2 || probe.endsWith('/')) break
            const match = lookupExact(probe)
            if (match) return match
        }
    }

    return null
}

export function calculateCost(
    model: string | null | undefined,
    promptTokens: number,
    completionTokens: number,
) {
    const pricing = findModelPricing(model)
    if (!pricing) return (promptTokens * 0.001 + completionTokens * 0.002) / 1000

    // LiteLLM prices are per token, not per 1k.
    const inputCost = pricing.input_cost_per_token ?? 0
    const outputCost = pricing.output_cost_per_token ?? inputCost
    return promptTokens * inputCost + completionTokens * outputCost
}

export function getPricingStatus(): PricingStatus {
    return {
        source: pricingSource,
        last_updated: lastUpdated,
        model_count: Object.keys(pricingData).length,
        upstream_url: config.pricingUrl,
    }
}

loadFallbackPricing()
export const ready = loadPricing()
setInterval(loadPricing, REFRESH_INTERVAL_MS).unref()
