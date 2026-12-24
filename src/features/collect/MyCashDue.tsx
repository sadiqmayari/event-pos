import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { supabase } from '../../lib/supabase'
import { formatRs } from '../../lib/money'
import { isPartCash } from '../../lib/types'
import { cx } from '../../components/ui'
import { useAuth } from '../../auth/AuthProvider'
import { useCurrentEvent } from '../events/useEvents'

/** The logged-in cashier's own invoices whose cash is not yet handed in at the desk. */
export function useMyCashDue() {
  const { profile } = useAuth()
  const { event } = useCurrentEvent()
  return useQuery({
    // under ['sales'] so the sales realtime channel refreshes it when the desk marks cash
    queryKey: ['sales', 'my-cash-due', profile?.id, event?.id],
    enabled: Boolean(profile?.id && event?.id),
    refetchInterval: 20_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('sales').select('cash_amount')
        .eq('event_id', event!.id).eq('cashier_id', profile!.id).eq('status', 'completed')
        .gt('cash_amount', 0).is('cash_received_at', null)
      if (error) throw error
      const rows = data as { cash_amount: number }[]
      return { count: rows.length, amount: rows.reduce((t, r) => t + Number(r.cash_amount), 0) }
    },
  })
}

/** Blinking banner on the Sell screen: "Cash to hand in · Rs 7,350 · 3 invoices". */
export function MyCashDue({ className }: { className?: string }) {
  const { data } = useMyCashDue()
  if (!data?.count) return null
  return (
    <Link to="/history" className={cx('chip-pending flex items-center gap-3 rounded-2xl border-2 border-amber-500 bg-amber-50 px-4 py-2 text-amber-950', className)}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="3" /></svg>
      <span className="text-sm">Cash to hand in at the main table</span>
      <span className="ml-auto text-lg font-extrabold tabular-nums">{formatRs(data.amount)} · {data.count} invoice{data.count === 1 ? '' : 's'}</span>
    </Link>
  )
}

/** Small per-invoice chip for history lists. */
export function HandoverChip({ sale }: { sale: { status: string; payment_method: string; total: number; cash_amount: number; cash_received_at?: string | null } }) {
  if (sale.status !== 'completed') return null
  if (sale.cash_amount <= 0) return <span className="rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-600">{sale.total === 0 ? 'Free' : sale.payment_method === 'qr' ? 'QR' : 'Card'}</span>
  if (sale.cash_received_at) {
    return <span className="rounded-full border border-emerald-600 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">✓ Handed in {new Date(sale.cash_received_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
  }
  return <span className="rounded-full border border-amber-500 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900">{isPartCash(sale.payment_method) ? `Cash ${formatRs(sale.cash_amount)} pending` : 'Cash pending'}</span>
}
