export function formatTime(timestamp: number | string): string {
  const date = new Date(timestamp)
  const now = new Date()
  const isToday = date.toDateString() === now.toDateString()

  if (isToday) {
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatNumber(num: number | null | undefined): string {
  if (num == null) return '-'
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + 'M'
  if (num >= 1_000) return (num / 1_000).toFixed(1) + 'K'
  return num.toString()
}

export function formatCost(cost: number | null | undefined): string {
  if (cost == null) return '-'
  if (cost === 0) return '$0.00'
  if (cost < 0.01) return '<$0.01'
  return '$' + cost.toFixed(2)
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms == null) return '-'
  if (ms < 1000) return Math.round(ms) + 'ms'
  return (ms / 1000).toFixed(1) + 's'
}

export function formatExactCost(value: number | null | undefined): string {
  if (value == null) return '—'
  if (value !== 0 && Math.abs(value) < 0.00000001) return '<$0.00000001'
  return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 })
}
export function formatTimestamp(value: number): string {
  return new Date(value).toLocaleString('en-US', { timeZoneName: 'short' })
}
export function plural(value: number, noun: string): string {
  return `${value.toLocaleString()} ${noun}${value === 1 ? '' : 's'}`
}

export function formatLogBody(body: unknown, fallback = '-'): string {
  if (body == null) return fallback
  if (typeof body === 'string') {
    return body === '' || body === 'null' ? fallback : body
  }
  return typeof body === 'object' ? JSON.stringify(body, null, 2) : String(body)
}

export function getDateRange(range: string): number | null {
  if (!range) return null
  const now = Date.now()
  const hour = 60 * 60 * 1000
  const day = 24 * hour

  switch (range) {
    case '1h':
      return now - hour
    case '24h':
      return now - day
    case '7d':
      return now - 7 * day
    default:
      return null
  }
}
