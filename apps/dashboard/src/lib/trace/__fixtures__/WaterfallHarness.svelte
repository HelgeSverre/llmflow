<script lang="ts">
  import SpanWaterfall from '$lib/components/trace-viewer/SpanWaterfall.svelte'
  import type { SpanInput } from '../viewport.svelte'

  let spans = $state<SpanInput[]>([])
  let traceId = $state('a')
  let selectedId = $state<string | null>(null)
  let onSelectCb = $state<((id: string | null) => void) | undefined>(undefined)

  export function update(
    next: SpanInput[],
    id = 'a',
    nextSelected?: string | null,
    onSelect?: (id: string | null) => void,
  ) {
    spans = next
    traceId = id
    if (nextSelected !== undefined) selectedId = nextSelected
    if (onSelect !== undefined) onSelectCb = onSelect
  }
</script>

<SpanWaterfall {spans} {traceId} {selectedId} onSelect={onSelectCb} />
