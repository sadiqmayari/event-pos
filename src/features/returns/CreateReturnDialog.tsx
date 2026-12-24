import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Minus, Plus } from 'lucide-react'
import { Button, cx, ErrorBox, Field, Input, Modal, Spinner } from '../../components/ui'
import { supabase } from '../../lib/supabase'
import { errorMessage, toAppError } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { formatDateTime } from '../../lib/time'
import { PAYMENT_LABEL, REFUND_LABEL, type RefundMethod, type Sale, type SaleReturn } from '../../lib/types'
import { useCurrentEvent } from '../events/useEvents'
import { useSale } from '../history/useSales'
import { printReturn, usePrinterConfig } from '../receipts/printer'
import { refundFor, returnLines } from './returnMath'
import { useReturnsOfSale } from './useReturns'

/** Admin: make a return (R-1, R-2 …) linked to an invoice. Without a saleId it asks for the invoice number first. */
export function CreateReturnDialog({ saleId, onClose, onOpenReturn }: { saleId: string | null; onClose: () => void; onOpenReturn: (id: string) => void }) {
  const [id, setId] = useState(saleId)
  const sale = useSale(id)
  const returns = useReturnsOfSale(sale.data)
  // kept here: saving refreshes the invoice, which reloads the form below
  const [done, setDone] = useState<SaleReturn | null>(null)
  if (done) return <ReturnDone saved={done} onClose={onClose} />
  if (!id) return <FindInvoice onClose={onClose} onFound={setId} />
  const err = sale.error ?? returns.error
  // wait for fresh data: the refund depends on what was returned before
  if (err || !sale.data || sale.isFetching && !sale.isFetchedAfterMount || (sale.data.returns_count && !returns.data)) {
    return <Modal open onClose={onClose} title="New return">{err ? <ErrorBox>{errorMessage(err)}</ErrorBox> : <Spinner />}</Modal>
  }
  return <ReturnForm sale={sale.data} previous={sale.data.returns_count ? returns.data ?? [] : []} onClose={onClose} onOpenReturn={onOpenReturn} onDone={setDone} />
}

function FindInvoice({ onClose, onFound }: { onClose: () => void; onFound: (id: string) => void }) {
  const { event } = useCurrentEvent()
  const [no, setNo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function find(e: FormEvent) {
    e.preventDefault()
    if (!no || !event) return
    setBusy(true); setError(null)
    const { data, error } = await supabase.from('sales').select('id').eq('event_id', event.id).eq('invoice_no', Number(no)).maybeSingle()
    setBusy(false)
    if (error) return setError(errorMessage(error))
    if (!data) return setError(`There is no invoice #${no} in this event.`)
    onFound(data.id as string)
  }
  return (
    <Modal open onClose={onClose} title="New return" size="sm">
      <form onSubmit={(e) => void find(e)} className="space-y-3">
        {!event && <ErrorBox>No event is open.</ErrorBox>}
        {error && <ErrorBox>{error}</ErrorBox>}
        <Field label="Invoice number" hint="It is on the customer's receipt.">
          <Input autoFocus inputMode="numeric" className="text-xl font-bold" value={no} onChange={(e) => setNo(e.target.value.replace(/\D/g, ''))} placeholder="e.g. 29" />
        </Field>
        <Button type="submit" size="lg" className="w-full" busy={busy} disabled={!no || !event}>Find invoice</Button>
      </form>
    </Modal>
  )
}

function ReturnForm({ sale, previous, onClose, onOpenReturn, onDone }: {
  sale: Sale; previous: SaleReturn[]; onClose: () => void; onOpenReturn: (id: string) => void; onDone: (r: SaleReturn) => void
}) {
  const qc = useQueryClient()
  const { event } = useCurrentEvent()
  const [returnId] = useState(() => crypto.randomUUID()) // same id on every try, so a retry never refunds twice
  const [good, setGood] = useState<Record<string, number>>({})
  const [damaged, setDamaged] = useState<Record<string, number>>({})
  const [method, setMethod] = useState<RefundMethod | null>(null)
  const [ref, setRef] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const lines = returnLines(sale, previous)
  const now = Object.fromEntries(lines.map((l) => [l.key, (good[l.key] ?? 0) + (damaged[l.key] ?? 0)]))
  const count = Object.values(now).reduce((a, b) => a + b, 0)
  const refund = refundFor(sale, previous, lines, now)
  const blocked = sale.status !== 'completed' ? `Invoice #${sale.invoice_no} is voided, so nothing can be returned.`
    : sale.event_id !== event?.id ? 'Only invoices of the open event can be returned.'
    : lines.every((l) => l.left <= 0) ? `Everything on invoice #${sale.invoice_no} was already returned.` : null

  async function save() {
    if (!count || !method || !reason.trim()) return
    setBusy(true); setError(null)
    const items = lines.flatMap((l) => [
      ...(good[l.key] ? [{ ...l.ref, qty: good[l.key], damaged: false }] : []),
      ...(damaged[l.key] ? [{ ...l.ref, qty: damaged[l.key], damaged: true }] : []),
    ])
    const { data, error } = await supabase.rpc('create_return', {
      p: { id: returnId, sale_id: sale.id, refund_method: method, refund_ref: ref, reason, expected_total: refund, items },
    })
    setBusy(false)
    if (error) {
      const e = toAppError(error)
      void qc.invalidateQueries({ queryKey: ['sales'] }) // the invoice may have changed meanwhile
      return setError(e.code === 'NETWORK' ? 'No connection, so the return is NOT confirmed. Do not give the money yet. Press the button again when you are online; it will not be recorded twice.' : e.message)
    }
    onDone(data as SaleReturn)
    void qc.invalidateQueries({ queryKey: ['sales'] })
    void qc.invalidateQueries({ queryKey: ['products'] })
    void qc.invalidateQueries({ queryKey: ['stock'] })
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} size="lg" title={`Return from invoice #${sale.invoice_no}`}
      footer={blocked ? <Button variant="secondary" onClick={onClose}>Close</Button> : <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" className="flex-1 sm:flex-none" busy={busy} disabled={!count || !method || !reason.trim()} onClick={() => void save()}><span className="max-sm:hidden">Create return · </span>Refund {formatRs(refund)}</Button>
      </>}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{formatDateTime(sale.created_at)} · {sale.cashier_name} · {formatRs(sale.total)} paid by {PAYMENT_LABEL[sale.payment_method]}</p>
        {previous.length > 0 && (
          <p className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">
            Already returned: {previous.map((r, i) => <span key={r.id}>{i > 0 && ', '}<button type="button" className="font-bold underline" onClick={() => onOpenReturn(r.id)}>R-{r.return_no}</button> ({formatRs(r.total)})</span>)}
          </p>
        )}
        {blocked ? <ErrorBox>{blocked}</ErrorBox> : <>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-line">
            {lines.map((l) => {
              const g = good[l.key] ?? 0, d = damaged[l.key] ?? 0
              return (
                <li key={l.key} className={cx('px-4 py-3', l.left <= 0 && 'opacity-50')}>
                  <div className="font-semibold">{l.name}</div>
                  <div className="text-sm text-slate-500">{l.left <= 0 ? 'All returned' : l.left < l.sold ? `${l.left} of ${l.sold} can still be returned` : `${l.sold} sold`}{l.detail && ` · ${l.detail}`}</div>
                  {l.left > 0 && (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <Stepper label="Back to stock" name={l.name} value={g} max={l.left - d} onChange={(n) => setGood((x) => ({ ...x, [l.key]: n }))} />
                      <Stepper label="Damaged" name={l.name} value={d} max={l.left - g} onChange={(n) => setDamaged((x) => ({ ...x, [l.key]: n }))} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          <div className="flex items-center justify-between rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-line">
            <span className="text-sm text-slate-600">Refund<span className="block text-xs">after the discounts on this invoice</span></span>
            <span className="text-3xl font-extrabold whitespace-nowrap tabular-nums">{formatRs(refund)}</span>
          </div>
          <div>
            <div className="mb-1.5 text-sm font-semibold text-slate-700">How do you give the money back? *</div>
            <div className="grid grid-cols-2 gap-2">
              {(['cash', 'bank'] as const).map((m) => (
                <button key={m} type="button" aria-pressed={method === m} onClick={() => setMethod(m)}
                  className={cx('h-12 rounded-xl border-2 text-sm font-bold', method === m ? 'border-teal-700 bg-teal-700 text-white' : 'border-line bg-white text-slate-700 hover:border-slate-300')}>{REFUND_LABEL[m]}</button>
              ))}
            </div>
            {method === 'cash' && <p className="mt-1 text-xs text-slate-500">Paid from the main table. What the cashier hands in does not change.</p>}
          </div>
          {method === 'bank' && <Field label="Transfer reference (optional)"><Input value={ref} maxLength={60} onChange={(e) => setRef(e.target.value)} /></Field>}
          <Field label="Reason *"><Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong product, damaged pack" /></Field>
          {error && <ErrorBox>{error}</ErrorBox>}
        </>}
      </div>
    </Modal>
  )
}

function ReturnDone({ saved, onClose }: { saved: SaleReturn; onClose: () => void }) {
  const [printNote, setPrintNote] = useState<string | null>(null)
  const [printing, setPrinting] = useState(false)
  const [printed, setPrinted] = useState(false)
  const started = useRef(false)

  async function print(reprint: boolean) {
    setPrinting(true); setPrintNote(null)
    try {
      const p = await printReturn(saved, { reprint })
      setPrintNote(p.warning ?? null); setPrinted(true)
    } catch (e) { setPrintNote(errorMessage(e)) } finally { setPrinting(false) }
  }
  useEffect(() => {
    if (started.current || !usePrinterConfig.getState().autoPrint) return
    started.current = true
    void print(false)
  })

  return (
    <Modal open onClose={onClose} title="Return saved"
      footer={<div className="flex w-full gap-2">
        <Button variant="secondary" size="lg" className="flex-1" busy={printing} onClick={() => void print(printed)}>{printed ? 'Reprint slip' : 'Print slip'}</Button>
        <Button size="lg" className="flex-1" onClick={onClose}>Done</Button>
      </div>}>
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <CircleCheck className="size-9 shrink-0 text-emerald-600" aria-hidden />
          <div><div className="text-2xl font-extrabold">R-{saved.return_no}</div><div className="text-sm text-muted">from invoice #{saved.invoice_no}</div></div>
        </div>
        <div className="rounded-2xl bg-amber-50 px-4 py-3 text-center ring-1 ring-amber-200">
          <div className="text-sm font-semibold text-amber-900">{saved.refund_method === 'cash' ? 'Give back in cash from the main table' : 'Send back by bank transfer'}</div>
          <div className="text-5xl font-extrabold tracking-tight tabular-nums">{formatRs(saved.total)}</div>
        </div>
        {printNote && <p className="text-center text-sm text-amber-700">{printNote}</p>}
      </div>
    </Modal>
  )
}

function Stepper({ label, name, value, max, onChange }: { label: string; name: string; value: number; max: number; onChange: (n: number) => void }) {
  const btn = 'grid size-10 place-items-center rounded-lg bg-white ring-1 ring-line active:bg-slate-100 disabled:opacity-30'
  return (
    <div className={cx('rounded-xl p-2', value > 0 ? 'bg-teal-50 ring-1 ring-teal-300' : 'bg-slate-50')}>
      <div className="mb-1 text-center text-xs font-semibold text-slate-600">{label}</div>
      <div className="flex items-center justify-between">
        <button type="button" className={btn} disabled={value <= 0} aria-label={`Fewer: ${name}, ${label}`} onClick={() => onChange(value - 1)}><Minus className="size-4" aria-hidden /></button>
        <span className="text-xl font-extrabold tabular-nums">{value}</span>
        <button type="button" className={btn} disabled={value >= max} aria-label={`More: ${name}, ${label}`} onClick={() => onChange(value + 1)}><Plus className="size-4" aria-hidden /></button>
      </div>
    </div>
  )
}
