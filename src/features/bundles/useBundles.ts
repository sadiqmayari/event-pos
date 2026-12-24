import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import type { Bundle, Product } from '../../lib/types'
import { useCurrentEvent } from '../events/useEvents'

export const BUNDLES_KEY = ['bundles'] as const
const CACHE_KEY = 'event-pos-bundles-cache'

function readCache(eventId: string | null): Bundle[] | undefined {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { eventId: string; bundles: Bundle[] } | null
    return c && c.eventId === eventId ? c.bundles : undefined
  } catch { return undefined }
}

/** Bundles of the open event (cached for offline selling), live-updated. */
export function useBundles() {
  const qc = useQueryClient()
  const { event } = useCurrentEvent()
  const eventId = event?.id ?? null
  const q = useQuery({
    queryKey: [...BUNDLES_KEY, eventId],
    enabled: Boolean(eventId),
    queryFn: async () => {
      const { data, error } = await supabase.from('bundles').select('*, bundle_items(product_id, qty)').eq('event_id', eventId!).order('name')
      if (error) throw error
      const rows = (data as Bundle[]).map((b) => ({ ...b, price: Number(b.price) }))
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ eventId, bundles: rows })) } catch { /* not fatal */ }
      return rows
    },
    initialData: () => readCache(eventId),
    initialDataUpdatedAt: 0,
  })
  useEffect(() => {
    if (!eventId) return
    const ch = supabase.channel(`bundles-live-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bundles', filter: `event_id=eq.${eventId}` }, () => {
        void qc.invalidateQueries({ queryKey: BUNDLES_KEY })
      })
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [qc, eventId])
  return { ...q, bundles: eventId ? (q.data ?? []) : [] }
}

/** List price of one bundle's items bought separately. */
export function bundleListPrice(b: Bundle, byId: Map<string, Product>): number {
  return b.bundle_items.reduce((t, i) => t + (byId.get(i.product_id)?.price ?? 0) * i.qty, 0)
}

/** How many of this bundle can still be sold, given stock and what the cart already uses (oversell: items allowed to sell without stock have no limit). */
export function bundleAvailable(b: Bundle, byId: Map<string, Product>, used: Map<string, number>, oversell = false): number {
  if (!b.bundle_items.length) return 0
  return Math.max(0, Math.min(...b.bundle_items.map((i) => {
    const p = byId.get(i.product_id)
    if (!p || !p.active) return 0
    if (oversell && p.allow_oversell) return Infinity
    return Math.floor((p.stock_qty - (used.get(i.product_id) ?? 0)) / i.qty)
  })))
}

/** Units of each product taken by cart lines (loose items + bundle components). */
export function cartProductUsage(lines: { product_id: string; qty: number; bundle?: { components: { product_id: string; qty: number }[] } }[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const l of lines) {
    if (l.bundle) for (const c of l.bundle.components) m.set(c.product_id, (m.get(c.product_id) ?? 0) + c.qty * l.qty)
    else m.set(l.product_id, (m.get(l.product_id) ?? 0) + l.qty)
  }
  return m
}
