import { BaseProvider, type ProviderRequest, type ProviderTarget } from './base'

export interface OpenAICompatibleConfig {
    name: string
    displayName?: string
    hostname: string
    port?: number
    basePath?: string
    stripV1?: boolean
    extraHeaders?: Record<string, string>
}

/**
 * Generic OpenAI-compatible provider.
 * Used for Groq, Mistral, Together, etc.
 */
export class OpenAICompatibleProvider extends BaseProvider {
    basePath: string
    stripV1: boolean
    extraHeaders: Record<string, string>

    constructor(config: OpenAICompatibleConfig) {
        super()
        this.name = config.name
        this.displayName = config.displayName || config.name
        this.hostname = config.hostname
        this.port = config.port || 443
        this.basePath = config.basePath || ''
        this.stripV1 = config.stripV1 ?? false
        this.extraHeaders = config.extraHeaders || {}
    }

    override getTarget(req: ProviderRequest): ProviderTarget {
        const path =
            this.stripV1 && (req.path === '/v1' || req.path.startsWith('/v1/'))
                ? req.path.slice(3) || '/'
                : req.path
        return { ...this.passthroughTarget(req), path: this.basePath + path }
    }

    override transformRequestHeaders(
        headers: Record<string, string | undefined>,
    ): Record<string, string | undefined> {
        return { ...super.transformRequestHeaders(headers), ...this.extraHeaders }
    }
}

// Pre-configured providers
export const GroqProvider = new OpenAICompatibleProvider({
    name: 'groq',
    displayName: 'Groq',
    hostname: 'api.groq.com',
    basePath: '/openai',
})

export const MistralProvider = new OpenAICompatibleProvider({
    name: 'mistral',
    displayName: 'Mistral AI',
    hostname: 'api.mistral.ai',
})

export const TogetherProvider = new OpenAICompatibleProvider({
    name: 'together',
    displayName: 'Together AI',
    hostname: 'api.together.xyz',
})

export const PerplexityProvider = new OpenAICompatibleProvider({
    name: 'perplexity',
    displayName: 'Perplexity',
    hostname: 'api.perplexity.ai',
    basePath: '',
    stripV1: true,
})

export const OpenRouterProvider = new OpenAICompatibleProvider({
    name: 'openrouter',
    displayName: 'OpenRouter',
    hostname: 'openrouter.ai',
    basePath: '/api',
})
