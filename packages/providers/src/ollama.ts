import { config } from '@llmflow/shared/config'
import { BaseProvider, type ProviderRequest, type ProviderTarget } from './base'

/** Ollama: a local LLM server with an OpenAI-compatible API over plain HTTP, no key. */
export class OllamaProvider extends BaseProvider {
    override name = 'ollama'
    override displayName = 'Ollama'
    override protocol = 'http' as const

    override passthroughTarget(req: ProviderRequest): ProviderTarget {
        return {
            hostname: config.ollamaHost,
            port: config.ollamaPort,
            path: req.path,
            protocol: this.protocol,
        }
    }

    override transformRequestHeaders(
        _headers: Record<string, string | undefined>,
    ): Record<string, string | undefined> {
        return { 'Content-Type': 'application/json' }
    }
}
