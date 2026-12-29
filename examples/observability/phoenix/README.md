# Phoenix (Arize) Integration

[Phoenix](https://phoenix.arize.com/) is Arize's open-source LLM observability platform.

## Quick Start

1. Start Phoenix:

   ```bash
   docker compose up -d
   ```

2. Configure LLMFlow (add to `.env` in project root):

   ```bash
   OTLP_EXPORT_TRACES_ENDPOINT=http://localhost:6006/v1/traces
   OTLP_EXPORT_PROTOCOL=http/protobuf
   ```

3. Restart LLMFlow:

   ```bash
   bun run start
   ```

4. Make some LLM requests through the proxy

5. View traces:
   - **Phoenix UI**: http://localhost:6006
   - **LLMFlow Dashboard**: http://127.0.0.1:1337

## Arize Cloud

For hosted Arize / Phoenix Cloud (not checked against LLMFlow; see the Arize / Phoenix OpenTelemetry docs for your deployment's exact endpoint and auth headers — Arize Cloud uses `space_id` and `api_key`):

```bash
# .env
OTLP_EXPORT_TRACES_ENDPOINT=https://app.phoenix.arize.com/v1/traces
OTLP_EXPORT_PROTOCOL=http/protobuf
OTLP_EXPORT_HEADERS=space_id=<space-id>,api_key=<api-key>
```

## Features

Phoenix provides:

- LLM trace visualization
- Token usage analytics
- Span performance metrics
- Embedding visualizations
- Built-in LLM evaluators

## Trace Attributes

LLMFlow exports these OpenTelemetry GenAI attributes by default (spans appear under their `service_name`, defaulting to `unknown_service`, rather than `"llmflow"`):

- `gen_ai.operation.name` - Operation name (`chat`, `embeddings`, `execute_tool`, `invoke_agent`, etc.)
- `gen_ai.provider.name` - Provider (`openai`, `anthropic`, etc.)
- `gen_ai.request.model` - Model name
- `gen_ai.usage.input_tokens` - Input tokens
- `gen_ai.usage.output_tokens` - Output tokens
- `gen_ai.usage.total_tokens` - Total tokens
- `llmflow.cost` - Estimated cost in USD
- `llmflow.span_type` - Operation type (`llm`, `chain`, `tool`, etc.)

Set `LLMFLOW_OTLP_LEGACY_ATTRS=1` to also export the deprecated v1.36.0 names (`gen_ai.system`, `gen_ai.usage.prompt_tokens`, `gen_ai.usage.completion_tokens`).

## Cleanup

```bash
docker compose down -v
```

Phoenix accepts OTLP protobuf only; with the default `http/json` it answers 415 Unsupported Media Type.
