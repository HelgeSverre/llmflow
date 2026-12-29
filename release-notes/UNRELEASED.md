# LLMFlow — Unreleased

<!-- Add user-visible changes here. `just release <version>` turns this file into release-notes/v<version>.md. -->

## Changed

- **Smaller Docker image:** switched the runtime image to Alpine Linux, significantly reducing image size.
- **Dependencies:** upgraded workspace dependencies to their latest compatible versions.
- **Bundled pricing:** included embedding models alongside chat, responses, and completion models.
- **`llmflow-sdk`:** added `flush()`, `client.responses.create()` support in `wrapOpenAI()`, lazy `LLMFLOW_URL` resolution, and safe serialization for circular/`BigInt` payloads.

## Fixed

- **Proxy, static serving, and API:** security and correctness fixes across proxy forwarding, static dashboard asset serving, and dashboard API handlers.
- **Pricing, OTLP, storage, and dashboard:** bug fixes across model pricing, OTLP ingestion/export (including explicit `OTLP_EXPORT_ENABLED=false`), SQLite persistence, and the dashboard UI.
- **Documentation and examples:** fixed `examples/run-all.sh` stats lookup, updated `docker/docker-compose.yml` from `MAX_TRACES` to `MAX_SPANS`, and aligned README, SDK, website, and observability example docs with current behavior.
