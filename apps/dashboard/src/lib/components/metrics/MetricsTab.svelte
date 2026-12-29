<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { connectionStatus } from '$lib/stores/websocket.svelte'
  import { metrics } from '$lib/stores/metrics.svelte'
  import RequestView from '$lib/components/shared/RequestView.svelte'
  import { metricsState, metricSummaryState } from '$lib/stores/metrics.svelte'
  import MetricsSummary from './MetricsSummary.svelte'
  import MetricsTable from './MetricsTable.svelte'
  import {
    initMetricsSync,
    metricFilters,
    filterOptions,
    loadMetrics,
    loadMetricsSummary,
    loadFilterOptions,
    reloadMetrics,
    clearFilters,
  } from '$lib/stores/metrics.svelte'
  import { tabState } from '$lib/stores/tabs.svelte'

  function handleNameChange(e: Event) {
    metricFilters.name = (e.target as HTMLSelectElement).value
    reloadMetrics()
  }

  function handleServiceChange(e: Event) {
    metricFilters.service_name = (e.target as HTMLSelectElement).value
    reloadMetrics()
  }

  function handleTypeChange(e: Event) {
    metricFilters.metric_type = (e.target as HTMLSelectElement).value
    reloadMetrics()
  }

  function handleClear() {
    clearFilters()
  }

  onMount(() => initMetricsSync())

  $effect(() => {
    if (tabState.current === 'metrics') {
      untrack(() => {
        void loadFilterOptions()
        reloadMetrics()
      })
    }
  })
</script>

<div class="filter-bar" data-testid="metrics-filters">
  <select
    id="metricNameFilter"
    aria-label="Metric"
    data-testid="metrics-name-filter"
    value={metricFilters.name}
    onchange={handleNameChange}
  >
    <option value="">All Metrics</option>
    {#if metricFilters.name && !filterOptions.names.includes(metricFilters.name)}
      <option value={metricFilters.name} selected>{metricFilters.name}</option>
    {/if}
    {#each filterOptions.names as name}
      <option value={name} selected={name === metricFilters.name}>{name}</option>
    {/each}
  </select>
  <select
    id="metricServiceFilter"
    aria-label="Service"
    data-testid="metrics-service-filter"
    value={metricFilters.service_name}
    onchange={handleServiceChange}
  >
    <option value="">All Services</option>
    {#if metricFilters.service_name && !filterOptions.services.includes(metricFilters.service_name)}
      <option value={metricFilters.service_name} selected>{metricFilters.service_name}</option>
    {/if}
    {#each filterOptions.services as service}
      <option value={service} selected={service === metricFilters.service_name}>{service}</option>
    {/each}
  </select>
  <select
    id="metricTypeFilter"
    aria-label="Type"
    data-testid="metrics-type-filter"
    value={metricFilters.metric_type}
    onchange={handleTypeChange}
  >
    <option value="">All Types</option>
    <option value="sum">Sum (Counter)</option>
    <option value="gauge">Gauge</option>
    <option value="histogram">Histogram</option>
  </select>
  <button
    id="clearMetricFilters"
    class="btn-secondary"
    data-testid="metrics-clear-filters"
    onclick={handleClear}
  >
    Clear filters
  </button>
</div>

<div class="view-status">
  <span>
    {metrics.length} results · latest 100 matching records · Filters apply to this view · All time ·
    {connectionStatus.value === 'connected' ? 'Live' : 'Disconnected · use Refresh'}
  </span><button
    class="btn-secondary"
    onclick={() => {
      reloadMetrics()
      void loadFilterOptions()
    }}
  >
    Refresh
  </button>
</div>
<RequestView state={metricsState} retry={loadMetrics}>
  <div class="metrics-layout">
    <RequestView state={metricSummaryState} retry={loadMetricsSummary}>
      <MetricsSummary />
    </RequestView>
    <div class="metrics-table-container">
      <MetricsTable />
    </div>
  </div>
</RequestView>
