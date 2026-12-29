<script lang="ts">
  import type { SpanRow } from '$lib/trace/viewport.svelte'
  import { spanColor } from '$lib/utils/badges'
  import { formatLatency } from '$lib/utils/format'

  interface Props {
    row: SpanRow
    selected: boolean
    onClick: (id: string) => void
    onToggle: (id: string) => void
  }

  let { row, selected, onClick, onToggle }: Props = $props()

  const INDENT_PX = 14
  const ROW_HEIGHT_PX = 28
</script>

<div
  class={['span-row', { selected }]}
  style="height: {ROW_HEIGHT_PX}px"
  onclick={() => onClick(row.id)}
  onkeydown={(e) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onClick(row.id)
    }
  }}
  role="treeitem"
  aria-selected={selected}
  aria-label={row.name}
  aria-level={row.depth + 1}
  aria-expanded={row.hasChildren ? row.expanded : undefined}
  tabindex="0"
>
  <div class="label-col" style="padding-left: {row.depth * INDENT_PX + 4}px">
    {#if row.hasChildren}
      <button
        class="caret"
        onclick={(e) => {
          e.stopPropagation()
          onToggle(row.id)
        }}
        aria-label={row.expanded ? 'Collapse span' : 'Expand span'}
      >
        {row.expanded ? '▾' : '▸'}
      </button>
    {:else}
      <span class="caret-spacer"></span>
    {/if}
    <span class="span-name" title={row.name}>{row.name}</span>
    {#if row.error || Number(row.status) >= 400}
      <span class="failure-badge">Error</span>
    {:else if row.has_child_error}
      <span class="failure-badge">Child error</span>
    {/if}
    <span class="span-type">{row.span_type ?? ''}</span>
  </div>
  <div class="bar-col">
    <div
      class="span-bar"
      style:left="{row.xPx}px"
      style:width="{row.widthPx}px"
      style:background-color={spanColor(row.span_type)}
    ></div>
  </div>
  <div class="duration-col">{formatLatency(row.duration_ms)}</div>
</div>

<style>
  .span-row {
    display: grid;
    grid-template-columns: var(--waterfall-columns);
    column-gap: var(--waterfall-gap);
    align-items: center;
    cursor: pointer;
    border-bottom: 1px solid var(--border-light);
    font-size: 13px;
  }
  .span-row:hover {
    background: var(--bg-hover);
  }
  .span-row.selected {
    background: var(--bg-selected);
  }

  .label-col {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
  }
  .caret {
    background: none;
    border: 0;
    cursor: pointer;
    padding: 0 4px;
    color: var(--text-tertiary);
  }
  .caret-spacer {
    display: inline-block;
    width: 16px;
  }
  @container (max-width: 500px) {
    .span-type {
      display: none;
    }
  }
  .span-name {
    min-width: 0;
    flex: 1;
    font-family: var(--font-mono, ui-monospace, monospace);
    white-space: nowrap;
    text-overflow: ellipsis;
    overflow: hidden;
  }
  .span-type {
    font-size: 11px;
    opacity: 0.6;
  }

  .bar-col {
    position: relative;
    height: 100%;
    overflow: hidden;
  }
  .span-bar {
    position: absolute;
    top: 8px;
    height: 12px;
    border-radius: 3px;
  }

  .duration-col {
    text-align: right;
    padding-right: 8px;
    font-family: ui-monospace, monospace;
    font-size: 12px;
    color: var(--text-tertiary);
  }
</style>
