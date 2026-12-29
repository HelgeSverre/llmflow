<script lang="ts">
  import RequestView from '../shared/RequestView.svelte'
  import { tracesDetailState } from '$lib/stores/traces.svelte'

  import SpanWaterfall from '$lib/components/trace-viewer/SpanWaterfall.svelte'
  import SpanDetailPanel from '$lib/components/trace-viewer/SpanDetailPanel.svelte'
  import { selectedTrace, selectedTraceId, selectTrace } from '$lib/stores/traces.svelte'

  import { flattenTraceTree } from '$lib/trace/tree'

  let replaying = $state(false)
  let replayError = $state('')
  let replayGeneration = 0
  let replayController: AbortController | null = null

  function cancelReplay() {
    replayGeneration++
    replayController?.abort()
    replayController = null
    replaying = false
  }

  async function replay() {
    const span = selectedSpan
    if (!span || replaying || span.replay_unavailable_reason) return
    const generation = ++replayGeneration
    const originTraceId = selectedTraceId.value
    replayController?.abort()
    const controller = new AbortController()
    replayController = controller
    replaying = true
    replayError = ''
    try {
      const response = await fetch(`/api/spans/${encodeURIComponent(span.id)}/replay`, {
        method: 'POST',
        signal: controller.signal,
      })
      const result = (await response.json().catch(() => ({}))) as { id?: string; error?: string }
      if (generation !== replayGeneration || selectedTraceId.value !== originTraceId) return
      if (!response.ok) throw new Error(result.error || `Replay failed (${response.status})`)
      if (!result.id) throw new Error('Replay did not return a span ID')
      if (replayController === controller) replayController = null
      replaying = false
      await selectTrace(result.id)
    } catch (error) {
      if (generation !== replayGeneration || controller.signal.aborted) return
      replayError = error instanceof Error ? error.message : 'Replay failed'
    } finally {
      if (generation === replayGeneration) {
        if (replayController === controller) replayController = null
        replaying = false
      }
    }
  }

  let selectedId = $state<string | null>(null)
  // Reset span selection and abort any in-flight replay when the trace changes or unmounts.
  $effect(() => {
    selectedId = selectedTraceId.value
    replayError = ''
    return () => {
      cancelReplay()
    }
  })

  $effect(() => {
    void selectedId
    replayError = ''
  })

  const viewportSpans = $derived(flattenTraceTree(selectedTrace.value?.spans ?? []))
  const selectedSpan = $derived(viewportSpans.find((s) => s.id === selectedId) ?? null)
</script>

<div class="panel-right trace-panel" data-testid="traces-detail-panel">
  <RequestView
    state={tracesDetailState}
    retry={() => selectedTraceId.value && selectTrace(selectedTraceId.value)}
  >
    {#if selectedTrace.value}
      <div class="replay-bar">
        <button
          class="btn-secondary"
          disabled={!selectedSpan || replaying || !!selectedSpan.replay_unavailable_reason}
          onclick={replay}
        >
          {replaying ? 'Replaying…' : 'Replay request'}
        </button>
        <span>
          {selectedSpan?.replay_unavailable_reason ||
            'Runs a new provider request using the server’s configured credentials.'}
        </span>
        {#if replayError}<p role="alert">{replayError}</p>{/if}
      </div>
    {/if}
    {#if selectedTrace.value?.partial}
      <p class="partial-notice">
        Partial trace — some spans were evicted or have not arrived. Totals cover retained spans.
      </p>
    {/if}
    <div class="trace-detail">
      {#if selectedTrace.value && viewportSpans.length > 0}
        <div class="waterfall-pane">
          <SpanWaterfall
            spans={viewportSpans}
            {selectedId}
            traceId={selectedTraceId.value ?? undefined}
            onSelect={(id) => (selectedId = id)}
          />
        </div>
        <div class="detail-pane">
          <SpanDetailPanel span={selectedSpan} />
        </div>
      {:else}
        <div class="empty-state">
          {#if !selectedTrace.value}
            <p>Select a trace to view spans</p>
          {:else}
            <p>No spans found</p>
          {/if}
        </div>
      {/if}
    </div>
  </RequestView>
</div>

<style>
  .replay-bar {
    padding: 8px 12px;
    font-size: 12px;
    flex-shrink: 0;
  }
  .replay-bar span {
    margin-left: 8px;
    color: var(--text-tertiary);
  }
  .partial-notice {
    padding: 8px;
    color: var(--warning);
    flex-shrink: 0;
  }
  .trace-panel {
    container-type: inline-size;
  }

  .trace-detail {
    flex: 1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(280px, 38%);
    min-width: 0;
    min-height: 0;
  }

  @container (max-width: 1000px) {
    .trace-detail {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(100px, 30%) minmax(0, 1fr);
    }
  }

  .waterfall-pane,
  .detail-pane {
    min-width: 0;
    min-height: 0;
  }

  .empty-state {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    color: var(--text-tertiary);
    font-size: 14px;
  }
</style>
