<script lang="ts">
  let { value, label }: { value: string; label: string } = $props()
  let result = $state('')
  let timer: ReturnType<typeof setTimeout> | undefined

  function clearTimer() {
    clearTimeout(timer)
    timer = undefined
  }

  $effect(() => {
    void value
    result = ''
    clearTimer()
    return clearTimer
  })

  async function copy() {
    const current = value
    clearTimer()
    try {
      await navigator.clipboard.writeText(current)
      if (value !== current) return
      result = 'Copied'
      timer = setTimeout(() => {
        timer = undefined
        result = ''
      }, 2000)
    } catch {
      if (value !== current) return
      result = 'Could not copy. Select the ID to copy it manually.'
    }
  }
</script>

<button class="btn-secondary" title={value} onclick={copy}>Copy {label}</button>
{#if result}
  <span role="status">{result}</span>{#if result !== 'Copied'}<code>{value}</code>{/if}
{/if}
