import { config } from '@llmflow/shared/config'
import {
    apiKeyFrom,
    BaseProvider,
    ProviderRequestError,
    type ProviderRequest,
    type ProviderTarget,
} from './base'

const AZURE_RESOURCE_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/i

export interface AzureOpenAIProviderConfig {
    resource?: string
    apiVersion?: string
    deploymentMap?: Record<string, string>
}

/**
 * Azure OpenAI provider.
 *
 * Key differences from OpenAI:
 * - Endpoint: https://{resource}.openai.azure.com/openai/deployments/{deployment}/{endpoint}?api-version={version}
 * - Uses api-key header instead of Authorization Bearer
 * - Model name in request is mapped to deployment name in URL
 * - api-version query parameter is required
 * - Request/response format is same as OpenAI
 */
export class AzureOpenAIProvider extends BaseProvider {
    resource: string | undefined
    apiVersion: string | undefined
    deploymentMap: Record<string, string>

    override name = 'azure'
    override displayName = 'Azure OpenAI'

    constructor(options: AzureOpenAIProviderConfig = {}) {
        super()
        this.resource = options.resource
        this.apiVersion = options.apiVersion
        this.deploymentMap = options.deploymentMap || {}
    }

    /**
     * Map OpenAI model name to Azure deployment name.
     * Azure deployments often have dots removed (gpt-3.5-turbo -> gpt-35-turbo).
     */
    getDeploymentName(model: string): string {
        if (this.deploymentMap[model]) {
            return this.deploymentMap[model]
        }

        const configured = config.azureDeployment(model)
        if (configured) return configured

        // Default: use model name as deployment (common pattern)
        // Also try removing dots (gpt-3.5-turbo -> gpt-35-turbo)
        return model.replace(/\./g, '')
    }

    /**
     * Extract Azure resource name from headers or use configured default.
     */
    getResourceName(headers: Record<string, string | undefined> | undefined): string {
        const resource =
            headers?.['x-azure-resource'] ||
            headers?.['x-llmflow-azure-resource'] ||
            this.resource ||
            config.azureResource ||
            'azure-openai'
        if (!AZURE_RESOURCE_PATTERN.test(resource))
            throw new ProviderRequestError('Invalid Azure resource name')
        return resource
    }

    override getTarget(req: ProviderRequest): ProviderTarget {
        const reqBody = (req.body || {}) as { model?: string }
        const model = typeof reqBody.model === 'string' && reqBody.model ? reqBody.model : 'gpt-4'
        const deployment = this.getDeploymentName(model)
        const resource = this.getResourceName(req.headers)
        const apiVersion = this.apiVersion || config.azureApiVersion

        let endpoint = req.path
        if (endpoint.startsWith('/v1/')) {
            endpoint = endpoint.slice(3) // Remove /v1 prefix
        }

        const path = `/openai/deployments/${encodeURIComponent(deployment)}${endpoint}?api-version=${encodeURIComponent(apiVersion)}`

        return {
            hostname: `${resource}.openai.azure.com`,
            port: 443,
            path,
            protocol: 'https',
        }
    }

    override transformRequestHeaders(
        headers: Record<string, string | undefined>,
    ): Record<string, string | undefined> {
        return { 'Content-Type': 'application/json', 'api-key': apiKeyFrom(headers, 'api-key') }
    }
}
