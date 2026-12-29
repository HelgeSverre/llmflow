# Jaeger Integration

[Jaeger](https://www.jaegertracing.io/) is an open-source distributed tracing system.

## Quick Start

1. Start Jaeger:

   ```bash
   docker compose up -d
   ```

2. Configure LLMFlow (add to `.env` in project root):

   ```bash
   OTLP_EXPORT_ENDPOINT=http://localhost:4318/v1/traces
   ```

3. Restart LLMFlow:

   ```bash
   bun run start
   ```

4. Make some LLM requests through the proxy

5. View traces:
   - **Jaeger UI**: http://localhost:16686
   - **LLMFlow Dashboard**: http://127.0.0.1:1337

## Configuration

| Environment Variable   | Value                             | Description               |
| ---------------------- | --------------------------------- | ------------------------- |
| `OTLP_EXPORT_ENDPOINT` | `http://localhost:4318/v1/traces` | Jaeger OTLP HTTP endpoint |

## Viewing Traces

1. Open http://localhost:16686
2. Select your span's `service_name` from the Service dropdown (default: `unknown_service`, rather than `"llmflow"`)
3. Click "Find Traces"

## Trace Attributes

LLMFlow exports these OpenTelemetry GenAI attributes by default:

- `gen_ai.operation.name` - Operation name (`chat`, `embeddings`, `execute_tool`, `invoke_agent`, etc.)
- `gen_ai.provider.name` - Provider (`openai`, `anthropic`, etc.)
- `gen_ai.request.model` - Model name
- `gen_ai.usage.input_tokens` - Input tokens
- `gen_ai.usage.output_tokens` - Output tokens
- `gen_ai.usage.total_tokens` - Total tokens
- `llmflow.cost` - Estimated cost in USD
- `llmflow.span_type` - Type (`llm`, `chain`, `tool`, etc.)

Set `LLMFLOW_OTLP_LEGACY_ATTRS=1` to also export the deprecated v1.36.0 names (`gen_ai.system`, `gen_ai.usage.prompt_tokens`, `gen_ai.usage.completion_tokens`).

## Cleanup

```bash
docker compose down
```
