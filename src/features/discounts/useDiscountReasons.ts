import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import type { DiscountReason } from '../../lib/types'
import { useAuth } from '../../auth/AuthProvider'

const CACHE_KEY = 'event-pos-discount-reasons'
export const REASONS_KEY = ['discount_reasons'] as const

function readCache(): DiscountReason[] | undefined {
  try { return (JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as DiscountReason[] | null) ?? undefined } catch { return undefined }
}

/** All discount reasons (cached so discounts still work offline). */
export function useDiscountReasons() {
  return useQuery({
    queryKey: REASONS_KEY,
    queryFn: async () => {
      const { data, error } = await supabase.from('discount_reasons').select('*').order('name')
      if (error) throw error
      const rows = (data as DiscountReason[]).map((r) => ({
        ...r, default_value: r.default_value == null ? null : Number(r.default_value), max_value: r.max_value == null ? null : Number(r.max_value),
      }))
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(rows)) } catch { /* not fatal */ }
      return rows
    },
    initialData: readCache,
    initialDataUpdatedAt: 0,
  })
}

/** Collect-cash desk: admins always; other staff when an admin ticked it for them. */
export function useCanCollect() {
  const { profile, isAdmin } = useAuth()
  return isAdmin || Boolean(profile?.can_collect)
}

/** Admins always; other staff only when an admin switched it on for them. */
export function useCanDiscount() {
  const { profile, isAdmin } = useAuth()
  return isAdmin || Boolean(profile?.can_discount)
}
