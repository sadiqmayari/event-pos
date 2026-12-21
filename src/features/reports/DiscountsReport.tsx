import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { Button, ErrorBox, Select, Spinner } from '../../components/ui'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { downloadFile, toCsv } from '../../lib/csv'
import { formatDateTime, formatDayKey, localDateKey, userTimeZone } from '../../lib/time'

interface Row { reason: string; level: 'item' | 'bill'; cashier: string; invoice_no: number; sold_at: string; item: string | null; amount: number; note: string | null }

/** Every discount given (FOC, PR…), with who gave it and the note — admins only. */
export function DiscountsReport({ days, eventId }: { days: string[]; eventId: string | null }) {
  const today = localDateKey()
  const [period, setPeriod] = useState('all')
  const [showAll, setShowAll] = useState(false)
  const [from, to] = period === 'all' ? [days[0], days[days.length - 1]] : [period, period]
  const q = useQuery({
    queryKey: ['sales', 'report', 'discounts', eventId, from, to],
    enabled: Boolean(eventId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('discount_report', { p_from: from, p_to: to, p_tz: userTimeZone, p_event: eventId })
      if (error) throw error
      return (data as Row[]).map((r) => ({ ...r, amount: Number(r.amount), invoice_no: Number(r.invoice_no) }))
    },
  })
  const rows = q.data ?? []
  const byReason = useMemo(() => {
    const m = new Map<string, { count: number; amount: number }>()
    for (const r of rows) {
      const x = m.get(r.reason) ?? { count: 0, amount: 0 }
      m.set(r.reason, { count: x.count + 1, amount: x.amount + r.amount })
    }
    return [...m.entries()].sort((a, b) => b[1].amount - a[1].amount)
  }, [rows])
  const total = rows.reduce((s, r) => s + r.amount, 0)

  function exportCsv() {
    downloadFile(`discounts_${period === 'all' ? `${from}_to_${to}` : period}.csv`, toCsv(rows.map((r) => ({
      reason: r.reason, on: r.level === 'bill' ? 'whole bill' : r.item ?? '', amount: r.amount, note: r.note ?? '',
      cashier: r.cashier, invoice_no: r.invoice_no, date_time: formatDateTime(r.sold_at),
    }))))
  }

  return (
    <section className="space-y-3 rounded-2xl border border-line bg-white shadow-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-bold">Discounts by reason</h2>
        {q.isFetching && <Spinner className="size-5 text-teal-700" />}
        <Select className="w-auto" value={period} onChange={(e) => setPeriod(e.target.value)}>
          <option value="all">Whole event</option>
          {[...new Set([...days, today])].sort().map((d) => <option key={d} value={d}>{formatDayKey(d)}</option>)}
        </Select>
        <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>
      </div>
      {q.error && <ErrorBox>{errorMessage(q.error)}</ErrorBox>}
      {rows.length === 0 ? <p className="text-slate-500">No discounts given in this period.</p> : (
        <>
          <div className="flex flex-wrap gap-3">
            {byReason.map(([reason, v]) => (
              <div key={reason} className="rounded-xl bg-slate-50 px-4 py-2">
                <div className="text-sm text-slate-500">{reason} · {v.count}×</div>
                <div className="text-lg font-bold tabular-nums">{formatRs(v.amount)}</div>
              </div>
            ))}
            <div className="rounded-xl bg-teal-50 px-4 py-2">
              <div className="text-sm text-teal-800">All discounts · {rows.length}×</div>
              <div className="text-lg font-bold tabular-nums">{formatRs(total)}</div>
            </div>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase">
                <tr><th className="px-3 py-2">When</th><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Cashier</th><th className="px-3 py-2">Reason</th><th className="px-3 py-2">On</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Note</th></tr>
              </thead>
              <tbody>
                {(showAll ? rows : rows.slice(-50)).map((r, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(r.sold_at)}</td>
                    <td className="px-3 py-2">#{r.invoice_no}</td>
                    <td className="px-3 py-2">{r.cashier}</td>
                    <td className="px-3 py-2 font-semibold">{r.reason}</td>
                    <td className="px-3 py-2">{r.level === 'bill' ? 'Whole bill' : r.item}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatRs(r.amount)}</td>
                    <td className="px-3 py-2 text-slate-600">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 50 && !showAll && <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>Show all {rows.length}</Button>}
        </>
      )}
    </section>
  )
}
