import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'

const CACHE_KEY = 'event-pos-top-sellers'
interface Row { product_id: string; qty: number }

function readCache(eventId: string | null): Row[] | undefined {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { eventId: string; rows: Row[] } | null
    return c && c.eventId === eventId ? c.rows : undefined
  } catch { return undefined }
}

/** Product ids of the event's best sellers (all tills), best first. Cached so it shows offline and instantly. */
export function useTopSellers(eventId: string | null, limit = 8): string[] {
  const { data } = useQuery({
    queryKey: ['top-sellers', eventId, limit],
    enabled: !!eventId,
    initialData: () => readCache(eventId),
    initialDataUpdatedAt: 0,
    staleTime: 2 * 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('top_sellers', { p_event: eventId, p_limit: limit })
      if (error) throw error
      const rows = (data ?? []) as Row[]
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ eventId, rows })) } catch { /* storage full */ }
      return rows
    },
  })
  return (data ?? []).map((r) => r.product_id)
}
