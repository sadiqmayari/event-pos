import { useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { supabase } from '../../lib/supabase'
import type { Product, StockMovement } from '../../lib/types'
import { useCurrentEvent } from '../events/useEvents'

export const PRODUCTS_KEY = ['products'] as const
const CACHE_KEY = 'event-pos-products-cache'
const productsKey = (eventId: string | null) => [...PRODUCTS_KEY, eventId] as const

/** Last known product list of an event, so the sales screen works offline and opens instantly. */
function readCache(eventId: string | null): Product[] | undefined {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { eventId: string; products: Product[] } | Product[] | null
    return c && !Array.isArray(c) && c.eventId === eventId ? c.products : undefined
  } catch { return undefined }
}

async function fetchAllProducts(eventId: string): Promise<Product[]> {
  // PostgREST caps rows per request (default 1000), so page through.
  const pageSize = 1000
  const all: Product[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('products').select('*').eq('event_id', eventId).order('name').range(from, from + pageSize - 1)
    if (error) throw error
    all.push(...(data as Product[]))
    if (!data || data.length < pageSize) break
  }
  return all
}

function sortByName(a: Product, b: Product) {
  return a.name.localeCompare(b.name)
}

/**
 * Products of one event (default: the open event), kept live via Supabase Realtime
 * (stock changes on other tills appear instantly). Events never share products.
 */
export function useProducts(forEventId?: string | null) {
  const qc = useQueryClient()
  const { event } = useCurrentEvent()
  const eventId = forEventId === undefined ? (event?.id ?? null) : forEventId
  const isCurrent = eventId !== null && eventId === event?.id
  const query = useQuery({
    queryKey: productsKey(eventId),
    queryFn: () => fetchAllProducts(eventId!),
    enabled: Boolean(eventId),
    staleTime: 60_000,
    initialData: () => readCache(eventId),
    initialDataUpdatedAt: 0,
  })

  useEffect(() => {
    if (query.data && isCurrent) {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ eventId, products: query.data })) } catch { /* storage full: not fatal */ }
    }
  }, [query.data, eventId, isCurrent])

  useEffect(() => {
    if (!eventId) return
    const key = productsKey(eventId)
    const channel = supabase
      .channel(`products-live-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products', filter: `event_id=eq.${eventId}` },
        (payload: RealtimePostgresChangesPayload<Product>) => {
          qc.setQueryData<Product[]>(key, (old) => {
            if (!old) return old
            if (payload.eventType === 'DELETE') {
              const id = (payload.old as Partial<Product>).id
              return old.filter((p) => p.id !== id)
            }
            const row = payload.new as Product
            const exists = old.some((p) => p.id === row.id)
            const next = exists ? old.map((p) => (p.id === row.id ? row : p)) : [...old, row]
            return next.sort(sortByName)
          })
        })
      .subscribe((status) => {
        // After a reconnect we may have missed events — refetch to be safe.
        if (status === 'SUBSCRIBED') void qc.invalidateQueries({ queryKey: key })
      })
    return () => { void supabase.removeChannel(channel) }
  }, [qc, eventId])

  const categories = useMemo(
    () => [...new Set((query.data ?? []).map((p) => p.category))].sort((a, b) => a.localeCompare(b)),
    [query.data],
  )

  return { ...query, products: eventId ? (query.data ?? []) : [], categories, eventId }
}

/** Replace one product in the cache right after a successful write (Realtime will confirm). */
export function useUpsertProductInCache() {
  const qc = useQueryClient()
  return (p: Product) => qc.setQueryData<Product[]>(productsKey(p.event_id), (old) => {
    if (!old) return old
    const exists = old.some((x) => x.id === p.id)
    return (exists ? old.map((x) => (x.id === p.id ? p : x)) : [...old, p]).sort(sortByName)
  })
}

export function useStockMovements(productId: string | null) {
  return useQuery({
    queryKey: ['stock_movements', productId],
    enabled: Boolean(productId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('stock_movements').select('*').eq('product_id', productId!)
        .order('created_at', { ascending: false }).limit(15)
      if (error) throw error
      return data as StockMovement[]
    },
  })
}
