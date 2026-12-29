# LLMFlow — Unreleased

<!-- Add user-visible changes here. `just release <version>` turns this file into release-notes/v<version>.md. -->

## Removed

- **`llmflow-sdk` (`packages/sdk`):** removed the standalone JS tracing SDK and its example in favor of OpenTelemetry OTLP/HTTP, the HTTP proxy, and `POST /api/spans`.
