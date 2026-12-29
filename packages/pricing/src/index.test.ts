import { expect, test } from 'bun:test'
import fallback from '../pricing.fallback.json' with { type: 'json' }

// Offline: the upstream fetch must fail so only the bundled fallback is in use.
process.env.PRICING_URL = 'https://127.0.0.1:1/pricing.json'
const pricing = await import('./index')
await pricing.ready

test('offline status reports the fallback generation time, not the file mtime', () => {
    const status = pricing.getPricingStatus()
    expect(status.source).toBe('fallback')
    expect(status.last_updated).toBe(Date.parse(fallback.generated_at))
    expect(status.model_count).toBe(Object.keys(fallback.models).length)
})

test.each([
    ['gpt-5', 'gpt-5'],
    ['claude-sonnet-4-5', 'claude-sonnet-4-5'],
    ['gemini-2.5-pro', 'gemini/gemini-2.5-pro'],
    ['openai/gpt-5', 'gpt-5'],
    ['gpt-5-nano-2026-01-01', 'gpt-5-nano'],
    ['gpt-4o-mini-custom', 'gpt-4o-mini'],
    ['text-embedding-3-small', 'text-embedding-3-small'],
    ['openrouter/openai/gpt-6.2-astra', 'openrouter/openai/gpt-6.2-astra'],
    ['groq/openai/gpt-oss-120b', 'groq/openai/gpt-oss-120b'],
    ['meta-llama/llama-prompt-guard-2-22m', 'groq/meta-llama/llama-prompt-guard-2-22m'],
    ['together/Qwen/Qwen2.5-72B-Instruct', 'together_ai/Qwen/Qwen2.5-72B-Instruct'],
])('offline pricing prices %s from the fallback (%s)', (model, key) => {
    const rate = (
        fallback.models as Record<
            string,
            { input_cost_per_token: number; output_cost_per_token?: number }
        >
    )[key]!
    expect(rate.input_cost_per_token).toBeGreaterThan(0)
    const outputRate = rate.output_cost_per_token ?? rate.input_cost_per_token
    expect(pricing.calculateCost(model, 1000, 500)).toBeCloseTo(
        1000 * rate.input_cost_per_token + 500 * outputRate,
        12,
    )
})

test('short and unknown model names use the placeholder rate instead of matching a random model', () => {
    const placeholder = (1000 * 0.001 + 500 * 0.002) / 1000
    for (const model of ['o', 'a', 'gpt', 'nonexistent-model-xyz', '']) {
        expect(pricing.calculateCost(model, 1000, 500)).toBeCloseTo(placeholder, 12)
    }
})

test('the fallback carries a parseable generated_at and only priced models', () => {
    expect(Number.isNaN(Date.parse(fallback.generated_at))).toBe(false)
    for (const entry of Object.values(fallback.models)) {
        expect(typeof entry.input_cost_per_token).toBe('number')
    }
})

test('loadPricing reads PRICING_URL dynamically and rejects invalid payloads', async () => {
    let payload: unknown = ['not', 'an', 'object']
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: () => Response.json(payload),
    })
    const previousUrl = process.env.PRICING_URL
    try {
        process.env.PRICING_URL = server.url.href
        expect(pricing.getPricingStatus().upstream_url).toBe(server.url.href)

        // Array payload must not wipe fallback pricing.
        await pricing.loadPricing()
        expect(pricing.getPricingStatus().source).toBe('fallback')
        expect(pricing.getPricingStatus().model_count).toBe(Object.keys(fallback.models).length)

        // Primitive payload must not wipe fallback pricing.
        payload = 'bad'
        await pricing.loadPricing()
        expect(pricing.getPricingStatus().source).toBe('fallback')

        // Valid object replaces pricing and strips non-cost fields.
        payload = {
            'Custom-Model': {
                input_cost_per_token: 0.00001,
                output_cost_per_token: 0.00002,
                extra_huge_blob: 'ignored',
            },
            invalid_entry: 'not-an-object',
        }
        await pricing.loadPricing()
        expect(pricing.getPricingStatus().source).toBe('litellm')
        expect(pricing.getPricingStatus().model_count).toBe(1)
        expect(pricing.calculateCost('custom-model', 100, 50)).toBeCloseTo(0.002, 12)
    } finally {
        process.env.PRICING_URL = previousUrl
        server.stop(true)
    }
})
