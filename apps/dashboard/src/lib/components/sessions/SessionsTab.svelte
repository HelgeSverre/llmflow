<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { connectionStatus } from '$lib/stores/websocket.svelte'
  import {
    sessionsState,
    loadSessions,
    loadSession,
    isSessionLoading,
    initSessionsSync,
  } from '$lib/stores/sessions.svelte'
  import { selectTrace } from '$lib/stores/traces.svelte'
  import { setTab, tabState } from '$lib/stores/tabs.svelte'
  import { createDebounce } from '$lib/utils/debounce'
  import SessionList from './SessionList.svelte'
  import SessionDetail from './SessionDetail.svelte'

  let searchInput = $state(sessionsState.q)
  $effect(() => {
    searchInput = sessionsState.q
  })
  const searchDebounce = createDebounce(300)

  function refresh() {
    if (sessionsState.view === 'detail' && sessionsState.selectedId)
      void loadSession(sessionsState.selectedId)
    else void loadSessions()
  }

  function handleSearchInput(event: Event) {
    const value = (event.currentTarget as HTMLInputElement).value
    searchInput = value
    searchDebounce.schedule(() => {
      sessionsState.q = value
      void loadSessions(50, 0)
    })
  }

  function handleClear() {
    searchDebounce.cancel()
    searchInput = ''
    sessionsState.q = ''
    void loadSessions(50, 0)
  }

  onMount(() => {
    const stop = initSessionsSync(refresh)
    return () => {
      searchDebounce.cancel()
      stop()
    }
  })

  $effect(() => {
    if (tabState.current === 'sessions') {
      untrack(() => {
        if (sessionsState.view === 'detail' && sessionsState.selectedId) {
          if (!isSessionLoading(sessionsState.selectedId)) {
            void loadSession(sessionsState.selectedId)
          }
        } else {
          void loadSessions()
        }
      })
    }
  })

  function openTrace(traceId: string) {
    setTab('traces')
    void selectTrace(traceId)
  }
</script>

<div class="sessions-tab">
  {#if sessionsState.view === 'list'}
    <div class="filter-bar">
      <input
        type="text"
        aria-label="Search sessions"
        placeholder="Search session, trace name, agent or service"
        value={searchInput}
        oninput={handleSearchInput}
      /><button class="btn-secondary" onclick={handleClear}>Clear filters</button><button
        class="btn-secondary"
        onclick={refresh}
      >
        Refresh
      </button><span>
        All time · {connectionStatus.value === 'connected' ? 'Live' : 'Disconnected · use Refresh'}
      </span>
    </div>
    <SessionList />
  {:else}
    <button
      class="back"
      onclick={() => {
        sessionsState.view = 'list'
        void loadSessions()
      }}
    >
      ← back to sessions
    </button>
    <SessionDetail onOpenTrace={openTrace} />
  {/if}
</div>

<style>
  .sessions-tab {
    height: 100%;
    overflow: auto;
  }
  .back {
    background: none;
    border: 0;
    padding: 8px 16px;
    cursor: pointer;
    font-size: 12px;
    color: var(--text-tertiary);
  }
</style>
