import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import type { PaymentMethod, Sale } from '../../lib/types'

export interface PendingInvoice {
  id: string
  invoice_no: number
  temp_no: string | null
  cashier_id: string
  cashier_name: string
  created_at: string
  total: number
  cash_amount: number
  card_amount: number
  payment_method: PaymentMethod
  items_count: number
  adjusted: boolean
  bundle: string | null
}
export interface ReceivedInvoice {
  id: string
  invoice_no: number
  cashier_id: string
  cashier_name: string
  created_at: string
  cash_amount: number
  total: number
  received_at: string
  received_by_name: string | null
  adjusted: boolean
}
export interface VoidedAfter {
  id: string
  invoice_no: number
  cashier_name: string
  cash_amount: number
  received_at: string
  voided_at: string
  void_reason: string | null
}
export interface HandoverBoard { pending: PendingInvoice[]; received: ReceivedInvoice[]; voided_after: VoidedAfter[] }

export const HANDOVER_KEY = ['handover'] as const

/** Everything waiting at / received by the collect-cash desk. Polled: RLS hides other cashiers' rows from realtime. */
export function useHandoverBoard() {
  return useQuery({
    queryKey: HANDOVER_KEY,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('handover_board')
      if (error) throw error
      return data as HandoverBoard
    },
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  })
}

export function useRefreshHandover() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: HANDOVER_KEY })
}

export async function fetchHandoverSale(id: string): Promise<Sale> {
  const { data, error } = await supabase.rpc('handover_sale', { p_sale_id: id })
  if (error) throw error
  return data as Sale
}

export async function markCashReceived(ids: string[]): Promise<{ count: number; amount: number }> {
  const { data, error } = await supabase.rpc('mark_cash_received', { p_sale_ids: ids })
  if (error) throw error
  return data as { count: number; amount: number }
}

export async function unmarkCashReceived(id: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('unmark_cash_received', { p_sale_id: id, p_reason: reason })
  if (error) throw error
}
