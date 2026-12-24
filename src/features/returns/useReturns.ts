import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { dayRange } from '../../lib/time'
import type { Sale, SaleReturn } from '../../lib/types'

const SELECT = '*, items:sale_return_items(*), event:events(name)'
type Raw = SaleReturn & { event: { name: string } | null }

function clean({ event, ...r }: Raw): SaleReturn {
  return { ...r, event_name: event?.name ?? null, items: [...(r.items ?? [])].sort((a, b) => a.id - b.id) }
}

export async function fetchReturn(id: string): Promise<SaleReturn> {
  const { data, error } = await supabase.from('sale_returns').select(SELECT).eq('id', id).single()
  if (error) throw error
  return clean(data as Raw)
}

// keys start with 'sales': creating a return updates its invoice, so the live sales channel refreshes these too
export function useReturn(id: string) {
  return useQuery({ queryKey: ['sales', 'return', id], queryFn: () => fetchReturn(id) })
}

/** All returns made against one invoice. */
export function useReturnsOfSale(sale: Pick<Sale, 'id' | 'returns_count'> | null | undefined) {
  return useQuery({
    queryKey: ['sales', 'returns-of', sale?.id, sale?.returns_count],
    enabled: Boolean(sale?.returns_count),
    queryFn: async () => {
      const { data, error } = await supabase.from('sale_returns').select(SELECT).eq('sale_id', sale!.id).order('return_no')
      if (error) throw error
      return (data as Raw[]).map(clean)
    },
  })
}

/** Returns of an event, newest first; from/to are local days (null = all). */
export function useReturnsList(eventId: string | null, from: string | null, to: string | null, enabled = true) {
  return useQuery({
    queryKey: ['sales', 'returns', eventId, from, to],
    enabled: Boolean(eventId) && enabled,
    queryFn: async () => {
      const out: SaleReturn[] = []
      for (let at = 0; ; at += 1000) {
        let q = supabase.from('sale_returns').select(SELECT).eq('event_id', eventId!).order('return_no', { ascending: false })
        if (from) q = q.gte('created_at', dayRange(from).from)
        if (to) q = q.lt('created_at', dayRange(to).to)
        const { data, error } = await q.range(at, at + 999)
        if (error) throw error
        out.push(...(data as Raw[]).map(clean))
        if (data.length < 1000) return out
      }
    },
  })
}
