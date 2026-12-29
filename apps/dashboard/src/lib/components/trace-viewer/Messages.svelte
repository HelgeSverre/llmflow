<script lang="ts">
  let { value }: { value: unknown } = $props()
  function decode(input: unknown): unknown {
    if (typeof input !== 'string') return input
    try {
      return JSON.parse(input)
    } catch {
      return input
    }
  }
  function format(input: unknown): string {
    return typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '')
  }
  const decoded = $derived(decode(value))
  const messages = $derived.by(() => {
    const candidate =
      decoded && typeof decoded === 'object' && !Array.isArray(decoded)
        ? (decoded as Record<string, unknown>).messages
        : decoded
    if (!Array.isArray(candidate) || !candidate.length) return null
    const parsed = candidate.map(decode)
    return parsed.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).role === 'string',
    )
      ? (parsed as Record<string, unknown>[])
      : null
  })
  function parts(message: Record<string, unknown>): unknown[] {
    const body = message.parts ?? message.content
    if (Array.isArray(body)) return body
    if (body == null) return message.tool_calls ? [] : [message]
    return [body]
  }

  function renderPart(part: unknown): { heading?: string; body: unknown } {
    if (!part || typeof part !== 'object') return { body: part }
    const item = part as Record<string, unknown>
    if (item.type === 'text') return { body: item.content ?? item.text }
    if (item.type === 'tool_call' || item.type === 'tool_use') {
      return {
        heading: `Tool call: ${item.name ?? 'Unnamed tool'}`,
        body: item.arguments ?? item.input,
      }
    }
    if (item.type === 'tool_call_response' || item.type === 'tool_result') {
      const id = item.id ?? item.tool_use_id
      return {
        heading: `Tool response${id ? `: ${id}` : ''}`,
        body: item.response ?? item.result ?? item.content,
      }
    }
    return { body: item }
  }
</script>

<div class="messages">
  {#if messages}
    {#each messages as message}
      <article>
        <h3>{message.role}</h3>
        {#each parts(message).map(renderPart) as entry}
          {#if entry.heading}<h4>{entry.heading}</h4>{/if}
          <pre>{format(entry.body)}</pre>
        {/each}
        {#if message.tool_calls}
          <h4>Tool calls</h4>
          <pre>{format(message.tool_calls)}</pre>
        {/if}
      </article>
    {/each}
  {:else}
    <pre>{format(decoded)}</pre>
  {/if}
</div>

<style>
  article {
    padding: 12px;
    margin-bottom: 12px;
    border: 1px solid var(--border-primary);
    border-radius: 6px;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 13px;
    text-transform: capitalize;
  }
  h4 {
    margin: 8px 0;
    font-size: 12px;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    margin: 0;
    font: inherit;
  }
</style>
