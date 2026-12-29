# LLMFlow

**Local LLM observability. One command. No signup. No cloud.**

Track costs, tokens, and latency for OpenAI, Anthropic, Gemini, Ollama, and more.

## Quick Start

```bash
docker run -p 127.0.0.1:1337:1337 -p 127.0.0.1:8080:8080 helgesverre/llmflow
```

Then point your SDK at `http://127.0.0.1:8080/v1` and open `http://127.0.0.1:1337` to view traces.

The image is built for `linux/amd64` and `linux/arm64`.

## Ports

| Port | Description                   |
| ---- | ----------------------------- |
| 1337 | Web dashboard & OTLP receiver |
| 8080 | LLM proxy server              |

Inside the container both listeners bind to `0.0.0.0` (`DASHBOARD_HOST` and `PROXY_HOST`), so publish them on host loopback as above. LLMFlow has no authentication: dropping the `127.0.0.1:` prefix exposes the dashboard (including stored traces, OTLP ingestion, and request replay using any configured provider keys) on port 1337 and the proxy on port 8080 to your network without authentication.

## Persistent Storage

The container runs as the non-root user `bun` (uid/gid 1000) and keeps its data in `/home/bun/.llmflow`. Mount a volume there to persist it:

```bash
docker run -p 127.0.0.1:1337:1337 -p 127.0.0.1:8080:8080 \
  -v llmflow-data:/home/bun/.llmflow \
  helgesverre/llmflow
```

A bind mount must be writable by uid 1000.

### Migrating from `/root/.llmflow`

Images up to 0.4.1 ran as root with the data directory at `/root/.llmflow`. To keep an existing volume, give it to uid 1000 once and mount it at the new path:

```bash
docker run --rm -u 0 -v llmflow-data:/data --entrypoint chown helgesverre/llmflow -R 1000:1000 /data
docker run -p 127.0.0.1:1337:1337 -p 127.0.0.1:8080:8080 \
  -v llmflow-data:/home/bun/.llmflow \
  helgesverre/llmflow
```

A volume still mounted at `/root/.llmflow` is ignored: the server reads `DATA_DIR=/home/bun/.llmflow` and starts with an empty database.

## Environment Variables

| Variable         | Default              | Description                                 |
| ---------------- | -------------------- | ------------------------------------------- |
| `DASHBOARD_PORT` | `1337`               | Dashboard + OTLP receiver port              |
| `PROXY_PORT`     | `8080`               | Proxy server port                           |
| `DASHBOARD_HOST` | `0.0.0.0`            | Dashboard bind address inside the container |
| `PROXY_HOST`     | `0.0.0.0`            | Proxy bind address inside the container     |
| `DATA_DIR`       | `/home/bun/.llmflow` | SQLite + WAL directory                      |
| `DB_PATH`        | `$DATA_DIR/data.db`  | Override the SQLite file path               |
| `MAX_SPANS`      | `10000`              | Span-retention cap (oldest traces pruned)   |

The proxy forwards each client's own API key; provider API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and so on) in the container environment are only used to replay captured requests from the dashboard (pass them with `-e` or `--env-file`).

## Supported Providers

Route your LLM requests through LLMFlow with a path prefix or the `X-LLMFlow-Provider` header:

| Provider     | URL                                   |
| ------------ | ------------------------------------- |
| OpenAI       | `http://127.0.0.1:8080/v1` (default)  |
| Anthropic    | `http://127.0.0.1:8080/anthropic/v1`  |
| Gemini       | `http://127.0.0.1:8080/gemini/v1`     |
| Ollama       | `http://127.0.0.1:8080/ollama/v1`     |
| Groq         | `http://127.0.0.1:8080/groq/v1`       |
| Mistral      | `http://127.0.0.1:8080/mistral/v1`    |
| Azure OpenAI | `http://127.0.0.1:8080/azure/v1`      |
| Cohere       | `http://127.0.0.1:8080/cohere/v1`     |
| Together     | `http://127.0.0.1:8080/together/v1`   |
| OpenRouter   | `http://127.0.0.1:8080/openrouter/v1` |
| Perplexity   | `http://127.0.0.1:8080/perplexity/v1` |

To reach an Ollama server on the Docker host, set `OLLAMA_HOST=host.docker.internal` (on Linux, also add `--add-host=host.docker.internal:host-gateway`).

## OpenTelemetry

LLMFlow accepts OTLP/HTTP traces, logs, and metrics:

- Traces: `http://127.0.0.1:1337/v1/traces`
- Logs: `http://127.0.0.1:1337/v1/logs`
- Metrics: `http://127.0.0.1:1337/v1/metrics`

## Health Check

`GET http://127.0.0.1:1337/api/health` returns `{"status":"ok",...}`. The image's `HEALTHCHECK` polls it.

## Links

- [Website](https://www.llmflow.app)
- [GitHub](https://github.com/HelgeSverre/llmflow)
- [npm Package](https://www.npmjs.com/package/llmflow)

## License

MIT
