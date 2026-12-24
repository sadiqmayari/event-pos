import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Badge, Button, Card, cx, EmptyState, ErrorBox, Input, PageHeader, Segmented, Select, Spinner } from '../../components/ui'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { formatDayKey, formatTime, formatDate, localDateKey, eventDayKeys } from '../../lib/time'
import { PAYMENT_LABEL, type PaymentMethod } from '../../lib/types'
import { useSalesList, useStaffList, type SalesFilter } from './useSales'
import { SaleDetailDialog } from './SaleDetailDialog'
import { CreateReturnDialog } from '../returns/CreateReturnDialog'
import { ReturnDetailDialog } from '../returns/ReturnDetailDialog'
import { ReturnsTable } from '../returns/ReturnsTable'
import { useReturnsList } from '../returns/useReturns'
import { MyShiftCard } from '../reports/CashierCashup'
import { useAuth } from '../../auth/AuthProvider'
import { useEventInView } from '../events/useEvents'
import { EventPicker } from '../events/EventPicker'
import { HandoverChip } from '../collect/MyCashDue'

export function HistoryPage() {
  const { isAdmin } = useAuth()
  const staff = useStaffList()
  const { event, isCurrent } = useEventInView()
  const [fRaw, setF] = useState<Omit<SalesFilter, 'eventId'>>({ day: localDateKey(), invoice: '', cashierId: '', method: '', status: '', limit: 100 })
  const f: SalesFilter = { ...fRaw, eventId: event?.id ?? null }
  const [open, setOpen] = useState<string | null>(null)
  const [view, setView] = useState<'sales' | 'returns'>('sales')
  const [openReturn, setOpenReturn] = useState<string | null>(null)
  const [creating, setCreating] = useState<{ saleId: string | null } | null>(null)
  const { data, isLoading, isFetching, error } = useSalesList(f)
  const returns = useReturnsList(f.eventId, null, null, view === 'returns')
  const set = (patch: Partial<Omit<SalesFilter, 'eventId'>>) => setF((x) => ({ ...x, limit: 100, ...patch }))

  const days = useMemo(() => {
    const keys = new Set(eventDayKeys(event?.start_date ?? null, event?.days ?? 4))
    if (isCurrent) keys.add(localDateKey())
    return [...keys].sort()
  }, [event, isCurrent])

  const shown = data?.sales ?? []
  const completed = shown.filter((s) => s.status === 'completed')
  const sum = completed.reduce((a, s) => a + s.total, 0)

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-3 sm:p-6">
      <PageHeader title={isAdmin ? 'Sales history' : 'My sales'} subtitle={event?.name}
        actions={<>{isFetching && <Spinner className="size-5 text-teal-700" />}<EventPicker /></>} />

      {isCurrent && <MyShiftCard />}

      {isAdmin && (
        <div className="flex items-center justify-between gap-2">
          <Segmented value={view} onChange={setView} options={[{ value: 'sales', label: 'Sales' }, { value: 'returns', label: 'Returns' }]} />
          {isCurrent && <Button onClick={() => setCreating({ saleId: null })}>New return</Button>}
        </div>
      )}

      {view === 'returns' ? (
        returns.error ? <ErrorBox>{errorMessage(returns.error)}</ErrorBox>
          : !returns.data ? <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>
          : returns.data.length === 0 ? <EmptyState title="No returns yet">Tap New return and type the invoice number from the customer's receipt.</EmptyState>
          : <ReturnsTable rows={returns.data} onOpen={setOpenReturn} />
      ) : <>
      <Card className="grid grid-cols-2 gap-2 p-3 md:grid-cols-3 xl:grid-cols-6">
        <Input inputMode="numeric" placeholder="Invoice #" value={f.invoice} onChange={(e) => set({ invoice: e.target.value.replace(/\D/g, '') })} />
        <Select className="w-auto" value={f.day ?? ''} onChange={(e) => set({ day: e.target.value || null })} disabled={Boolean(f.invoice)}>
          <option value="">All dates</option>
          {days.map((d) => <option key={d} value={d}>{formatDayKey(d)}{d === localDateKey() ? ' (today)' : ''}</option>)}
        </Select>
        <Input type="date" className="w-auto" value={f.day ?? ''} onChange={(e) => set({ day: e.target.value || null })} disabled={Boolean(f.invoice)} />
        {isAdmin && (
          <Select className="w-auto" value={f.cashierId} onChange={(e) => set({ cashierId: e.target.value })}>
            <option value="">All cashiers</option>
            {(staff.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
          </Select>
        )}
        <Select className="w-auto" value={f.method} onChange={(e) => set({ method: e.target.value as PaymentMethod | '' })}>
          <option value="">All payments</option>
          <option value="cash">Cash</option>
          <option value="card">Card</option>
          <option value="qr">QR</option>
          <option value="split">Cash + Card</option>
          <option value="qr_cash">QR + Cash</option>
        </Select>
        <Select className="w-auto" value={f.status} onChange={(e) => set({ status: e.target.value as SalesFilter['status'] })}>
          <option value="">Completed & voided</option>
          <option value="completed">Completed only</option>
          <option value="voided">Voided only</option>
        </Select>
      </Card>

      {error && <ErrorBox>{errorMessage(error)}</ErrorBox>}
      {data && (
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <p className="text-sm font-medium text-muted">
            {data.count} sale{data.count === 1 ? '' : 's'}{shown.length < data.count ? ` (showing ${shown.length})` : ''}
          </p>
          <p className="text-sm text-muted">Completed total <b className="text-lg font-extrabold text-ink tabular-nums">{formatRs(sum)}</b></p>
        </div>
      )}

      {isLoading ? <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>
        : shown.length === 0 ? <EmptyState title="No sales found">Try another date or clear the filters.</EmptyState>
        : (
          <>
          {/* phones: one card per sale */}
          <ul className="space-y-2 md:hidden">
            {shown.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => setOpen(s.id)}
                  className={cx('flex w-full items-center gap-3 rounded-2xl border border-line bg-white p-3.5 text-left shadow-card active:bg-slate-50', s.status === 'voided' && 'opacity-60')}>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="text-base font-extrabold">#{s.invoice_no}</span>
                      {s.status === 'voided' ? <Badge tone="red">Void</Badge> : <HandoverChip sale={s} />}
                      {(s.returns_count ?? 0) > 0 && <Badge tone="amber">Returned {formatRs(s.returned_total ?? 0)}</Badge>}
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-muted">
                      {f.day ? formatTime(s.created_at) : `${formatDate(s.created_at)} ${formatTime(s.created_at)}`} · {s.cashier_name} · {PAYMENT_LABEL[s.payment_method]}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className={cx('block text-base font-extrabold tabular-nums', s.status === 'voided' && 'line-through')}>{formatRs(s.total)}</span>
                    <span className="block text-xs text-muted">{s.items_count} item{s.items_count === 1 ? '' : 's'}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-slate-300" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-2xl border border-line bg-white shadow-card md:block">
            <table className="w-full min-w-[720px]">
              <thead className="bg-slate-50 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Invoice</th><th className="px-4 py-3">Time</th><th className="px-4 py-3">Cashier</th>
                  <th className="px-4 py-3">Payment</th><th className="px-4 py-3 text-right">Items</th><th className="px-4 py-3 text-right">Total</th><th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.id} onClick={() => setOpen(s.id)} className={cx('cursor-pointer border-t border-slate-100 hover:bg-slate-50', s.status === 'voided' && 'text-slate-400')}>
                    <td className="px-4 py-3 font-bold">#{s.invoice_no}{(s.returns_count ?? 0) > 0 && <Badge tone="amber" className="ml-2">Returned {formatRs(s.returned_total ?? 0)}</Badge>}</td>
                    <td className="px-4 py-3">{f.day ? formatTime(s.created_at) : `${formatDate(s.created_at)} ${formatTime(s.created_at)}`}</td>
                    <td className="px-4 py-3">{s.cashier_name}</td>
                    <td className="px-4 py-3">{PAYMENT_LABEL[s.payment_method]}</td>
                    <td className="px-4 py-3 text-right">{s.items_count}</td>
                    <td className={cx('px-4 py-3 text-right font-semibold tabular-nums', s.status === 'voided' && 'line-through')}>{formatRs(s.total)}</td>
                    <td className="px-4 py-3 text-right">{s.status === 'voided' ? <Badge tone="red">Void</Badge> : <span className="inline-flex items-center gap-2"><HandoverChip sale={s} /><span className="text-sm font-semibold text-teal-700">View ›</span></span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      {data && shown.length < data.count && (
        <div className="text-center"><Button variant="secondary" onClick={() => setF((x) => ({ ...x, limit: x.limit + 100 }))}>Load more</Button></div>
      )}
      </>}
      <SaleDetailDialog saleId={open} onClose={() => setOpen(null)} onCreateReturn={(id) => setCreating({ saleId: id })} onOpenReturn={setOpenReturn} />
      {creating && <CreateReturnDialog saleId={creating.saleId} onClose={() => setCreating(null)} onOpenReturn={(id) => { setCreating(null); setOpenReturn(id) }} />}
      {openReturn && <ReturnDetailDialog returnId={openReturn} onClose={() => setOpenReturn(null)} onOpenSale={(id) => { setOpenReturn(null); setOpen(id) }} />}
    </div>
  )
}
