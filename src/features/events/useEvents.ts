import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { supabase } from '../../lib/supabase'
import type { EventRow } from '../../lib/types'

const CACHE_KEY = 'event-pos-current-event'
export const EVENTS_KEY = ['events'] as const

/** Last known open event — so a till keeps selling (and stamps sales with the right event) while offline. */
export function getCachedEvent(): EventRow | null {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as EventRow | null } catch { return null }
}

/** The open event (null = none open). Live: closing/opening an event updates every till. */
export function useCurrentEvent() {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: [...EVENTS_KEY, 'current'],
    queryFn: async () => {
      const { data, error } = await supabase.from('events').select('*').eq('status', 'open').maybeSingle()
      if (error) throw error
      const ev = (data as EventRow | null) ?? null
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(ev)) } catch { /* not fatal */ }
      return ev
    },
    initialData: getCachedEvent,
    initialDataUpdatedAt: 0,
    staleTime: 60_000,
  })

  useEffect(() => {
    const ch = supabase.channel(`events-live-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, () => {
        void qc.invalidateQueries({ queryKey: EVENTS_KEY })
      })
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [qc])

  return { ...q, event: q.data ?? null }
}

/** Every event, newest first (admins see them all). */
export function useEvents() {
  return useQuery({
    queryKey: [...EVENTS_KEY, 'all'],
    queryFn: async () => {
      const { data, error } = await supabase.from('events').select('*').order('opened_at', { ascending: false })
      if (error) throw error
      return data as EventRow[]
    },
  })
}

/** Which event an admin is looking at in Reports / History (null = the open event). */
export const useViewedEvent = create<{ eventId: string | null; set: (id: string | null) => void }>((set) => ({
  eventId: null,
  set: (eventId) => set({ eventId }),
}))

/** The event to show in Reports/History: the chosen past event, else the open one. */
export function useEventInView(): { event: EventRow | null; isCurrent: boolean; isLoading: boolean } {
  const { event: current, isLoading } = useCurrentEvent()
  const viewedId = useViewedEvent((s) => s.eventId)
  const all = useEvents()
  if (!viewedId || viewedId === current?.id) return { event: current, isCurrent: true, isLoading }
  const ev = all.data?.find((e) => e.id === viewedId) ?? null
  return { event: ev, isCurrent: false, isLoading: all.isLoading }
}
