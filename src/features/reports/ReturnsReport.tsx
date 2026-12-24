import { useState } from 'react'
import { Button, ErrorBox, Select, Spinner } from '../../components/ui'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { downloadFile, toCsv } from '../../lib/csv'
import { formatDateTime, formatDayKey, localDateKey } from '../../lib/time'
import { REFUND_LABEL } from '../../lib/types'
import { ReturnDetailDialog } from '../returns/ReturnDetailDialog'
import { ReturnsTable } from '../returns/ReturnsTable'
import { useReturnsList } from '../returns/useReturns'
import { SaleDetailDialog } from '../history/SaleDetailDialog'

export function ReturnsReport({ days, eventId }: { days: string[]; eventId: string | null }) {
  const [period, setPeriod] = useState('all')
  const [open, setOpen] = useState<string | null>(null)
  const [sale, setSale] = useState<string | null>(null)
  const day = period === 'all' ? null : period
  const q = useReturnsList(eventId, day, day)
  const rows = q.data ?? []
  const sum = (f: (r: (typeof rows)[number]) => boolean) => formatRs(rows.filter(f).reduce((t, r) => t + r.total, 0))

  function exportCsv() {
    downloadFile(`returns_${period === 'all' ? 'whole-event' : period}.csv`, toCsv(rows.flatMap((r) => r.items.map((i) => ({
      return_no: `R-${r.return_no}`, invoice_no: r.invoice_no, date_time: formatDateTime(r.created_at), product: i.name, bundle: i.bundle_name ?? '', qty: i.qty,
      refund: i.amount, condition: i.damaged ? 'damaged' : 'back to stock', refund_method: REFUND_LABEL[r.refund_method], refund_ref: r.refund_ref ?? '',
      reason: r.reason, made_by: r.created_by_name ?? '',
    })))))
  }

  return (
    <section className="space-y-3 rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-bold">Customer returns</h2>
        {q.isFetching && <Spinner className="size-5 text-teal-700" />}
        <Select className="w-auto" value={period} onChange={(e) => setPeriod(e.target.value)}>
          <option value="all">Whole event</option>
          {[...new Set([...days, localDateKey()])].sort().map((d) => <option key={d} value={d}>{formatDayKey(d)}</option>)}
        </Select>
        <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>
      </div>
      {q.error ? <ErrorBox>{errorMessage(q.error)}</ErrorBox> : rows.length === 0 ? <p className="text-slate-500">No returns in this period.</p> : <>
        <p className="text-sm text-slate-600">{rows.length} return{rows.length === 1 ? '' : 's'} · refunded <b>{sum(() => true)}</b> · cash {sum((r) => r.refund_method === 'cash')} · bank {sum((r) => r.refund_method === 'bank')}</p>
        <ReturnsTable rows={rows} onOpen={setOpen} />
      </>}
      {open && <ReturnDetailDialog returnId={open} onClose={() => setOpen(null)} onOpenSale={(id) => { setOpen(null); setSale(id) }} />}
      <SaleDetailDialog saleId={sale} onClose={() => setSale(null)} onOpenReturn={(id) => { setSale(null); setOpen(id) }} />
    </section>
  )
}
