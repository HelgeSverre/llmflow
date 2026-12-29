import { api } from '$lib/api/client'

export const services = $state<{ values: string[] }>({ values: [] })

let inFlight: Promise<void> | null = null

export function loadServices(): Promise<void> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      services.values = await api.get<string[]>('/api/services')
    } catch {
      /* Existing selections remain usable when discovery fails. */
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}
