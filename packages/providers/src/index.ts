import { BaseProvider, ProviderRequestError } from './base'
import { OpenAIProvider } from './openai'
import { OllamaProvider } from './ollama'
import { AnthropicProvider } from './anthropic'
import { GeminiProvider } from './gemini'
import { CohereProvider } from './cohere'
import { AzureOpenAIProvider } from './azure'
import { HeliconeProvider } from './helicone'
import {
    OpenAICompatibleProvider,
    GroqProvider,
    MistralProvider,
    TogetherProvider,
    PerplexityProvider,
    OpenRouterProvider,
} from './openai-compatible'
import type { ProviderListing } from './base'

interface ProxyLikeRequest {
    headers: Record<string, string | undefined>
    path: string
}

export interface ResolvedProvider {
    provider: BaseProvider
    cleanPath: string
}

/**
 * Provider Registry
 * Maps path prefixes to provider instances.
 */
export class ProviderRegistry {
    providers: Map<string, BaseProvider>
    defaultProvider: BaseProvider

    constructor() {
        this.providers = new Map()
        this.defaultProvider = new OpenAIProvider()

        // Path-based providers
        this.register('ollama', new OllamaProvider())
        this.register('anthropic', new AnthropicProvider())
        this.register('gemini', new GeminiProvider())
        this.register('cohere', new CohereProvider())
        this.register('azure', new AzureOpenAIProvider())
        this.register('groq', GroqProvider)
        this.register('mistral', MistralProvider)
        this.register('together', TogetherProvider)
        this.register('perplexity', PerplexityProvider)
        this.register('openrouter', OpenRouterProvider)
    }

    /** The provider registered under `prefix`, or the default (OpenAI) for 'openai'. */
    get(prefix: string): BaseProvider | undefined {
        return prefix === this.defaultProvider.name
            ? this.defaultProvider
            : this.providers.get(prefix)
    }

    /** Register a provider with a path prefix */
    register(prefix: string, provider: BaseProvider): void {
        this.providers.set(prefix.toLowerCase(), provider)
    }

    /** Get a provider based on request path or header */
    resolve(req: ProxyLikeRequest): ResolvedProvider {
        const headerProvider = req.headers['x-llmflow-provider']
        if (headerProvider) {
            const provider = this.get(headerProvider.toLowerCase())
            if (provider) {
                return {
                    provider,
                    cleanPath: req.path,
                }
            }
        }

        // Path prefix: /ollama/v1/... -> ollama provider
        const pathMatch = req.path.match(/^\/([^/]+)(\/.*)?$/)
        if (pathMatch) {
            const prefix = pathMatch[1].toLowerCase()
            if (this.providers.has(prefix)) {
                const cleanPath = pathMatch[2] || '/'
                return {
                    provider: this.providers.get(prefix) as BaseProvider,
                    cleanPath,
                }
            }
        }

        return {
            provider: this.defaultProvider,
            cleanPath: req.path,
        }
    }

    /** List all registered providers */
    list(): ProviderListing[] {
        const result: ProviderListing[] = [
            {
                name: this.defaultProvider.name,
                display_name: this.defaultProvider.displayName,
                prefix: '/v1/*',
                default: true,
            },
        ]

        for (const [prefix, provider] of this.providers) {
            result.push({
                name: provider.name,
                display_name: provider.displayName,
                prefix: `/${prefix}/v1/*`,
                default: false,
            })
        }

        return result
    }
}

// Singleton instance
export const registry = new ProviderRegistry()

/**
 * Providers reachable at /passthrough/<name>/*: requests in the provider's native format are
 * forwarded unchanged. They are the same instances as the translated routes, so both modes
 * record the same provider name.
 */
export const passthroughProviders: Record<string, BaseProvider> = {
    anthropic: registry.get('anthropic')!,
    gemini: registry.get('gemini')!,
    openai: registry.get('openai')!,
    helicone: new HeliconeProvider(),
}

export {
    BaseProvider,
    ProviderRequestError,
    OpenAIProvider,
    OllamaProvider,
    AnthropicProvider,
    GeminiProvider,
    CohereProvider,
    AzureOpenAIProvider,
    HeliconeProvider,
    OpenAICompatibleProvider,
    GroqProvider,
    MistralProvider,
    TogetherProvider,
    PerplexityProvider,
    OpenRouterProvider,
}
