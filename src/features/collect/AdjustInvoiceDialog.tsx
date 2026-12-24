import { useEffect, useMemo, useState } from 'react'
import { Button, cx, ErrorBox, Modal, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { supabase } from '../../lib/supabase'
import { formatRs } from '../../lib/money'
import { errorMessage } from '../../lib/errors'
import { discountAmount, type Discount } from '../../lib/pricing'
import type { DiscountReason, Sale, SaleItem } from '../../lib/types'
import { useDiscountReasons } from '../discounts/useDiscountReasons'
import { useAuth } from '../../auth/AuthProvider'
import { CUSTOM_PCT, CUSTOM_RS, discountToDraft, draftToDiscount, isCustom, ReasonDiscountEditor, type ReasonDraft } from '../sales/ReasonDiscountEditor'
import { printReceipt } from '../receipts/printer'
import { ChangePaymentForm } from '../history/ChangePaymentForm'
import { fetchHandoverSale, markCashReceived } from './useHandover'

const EMPTY: ReasonDraft = { reasonId: '', value: '', note: '' }

/** A saved discount without a reason (desk Rs / % discount) comes back as a custom draft. */
function customDraft(type: string | null | undefined, value: unknown, note: string | null | undefined): ReasonDraft {
  return { reasonId: type === 'percent' ? CUSTOM_PCT : CUSTOM_RS, value: String(Number(value ?? 0)), note: note ?? '' }
}
function itemDraft(i: SaleItem): ReasonDraft {
  if (!i.discount_amount) return EMPTY
  if (!i.discount_reason_id) return customDraft(i.discount_type, i.discount_value, i.discount_note)
  return discountToDraft({ type: i.discount_type ?? 'amount', value: Number(i.discount_value ?? 0), reasonId: i.discount_reason_id, note: i.discount_note ?? '' })
}
function billDraft(s: Sale): ReasonDraft {
  if (!s.bill_discount_amount) return EMPTY
  if (!s.bill_discount_reason_id) return customDraft(s.bill_discount_type, s.bill_discount_value, s.bill_discount_note)
  return discountToDraft({ type: s.bill_discount_type ?? 'amount', value: Number(s.bill_discount_value ?? 0), reasonId: s.bill_discount_reason_id, note: s.bill_discount_note ?? '' })
}
const same = (a: ReasonDraft, b: ReasonDraft) => a.reasonId === b.reasonId && a.value === b.value && a.note.trim() === b.note.trim()

function payload(d: ReasonDraft, reasons: DiscountReason[]) {
  if (!d.reasonId) return { clear: true }
  if (isCustom(d.reasonId)) return { custom: true, type: d.reasonId === CUSTOM_PCT ? 'percent' : 'amount', value: Number(d.value || 0), note: d.note.trim() }
  const r = reasons.find((x) => x.id === d.reasonId)
  return { reason_id: d.reasonId, type: r?.kind === 'amount' ? 'amount' : 'percent', value: r?.kind === 'free' ? null : Number(d.value || 0), note: d.note.trim() }
}

/** Collect-cash desk: add / change / remove discounts on an invoice that is still waiting for its cash. */
export function AdjustInvoiceDialog({ saleId, onClose, onDone }: { saleId: string | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const { data: reasons = [] } = useDiscountReasons()
  const { isAdmin } = useAuth()
  const [sale, setSale] = useState<Sale | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [lines, setLines] = useState<Record<number, ReasonDraft>>({})
  const [bill, setBill] = useState<ReasonDraft>(EMPTY)
  const [editing, setEditing] = useState<number | 'bill' | null>(null)
  const [paying, setPaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSale(null); setLoadErr(null); setError(null); setEditing(null); setPaying(false)
    if (!saleId) return
    fetchHandoverSale(saleId).then((s) => {
      setSale(s)
      setLines(Object.fromEntries((s.items ?? []).map((i) => [i.id, itemDraft(i)])))
      setBill(billDraft(s))
    }, (e) => setLoadErr(errorMessage(e)))
  }, [saleId])

  const calc = useMemo(() => {
    if (!sale) return null
    let invalid: string | null = null
    let sub = 0
    const rows = (sale.items ?? []).map((i) => {
      const gross = i.unit_price * i.qty
      if (i.bundle_line_id) { sub += i.line_total; return { i, gross, disc: gross - i.line_total, total: i.line_total, d: null as Discount | null } }
      const { discount, error } = draftToDiscount(lines[i.id] ?? EMPTY, reasons, gross)
      if (error && !invalid) invalid = `${i.name}: ${error}`
      const disc = discount ? discountAmount(gross, discount) : 0
      sub += gross - disc
      return { i, gross, disc, total: gross - disc, d: discount }
    })
    const b = draftToDiscount(bill, reasons, sub)
    if (b.error && !invalid) invalid = `Bill discount: ${b.error}`
    const billDisc = b.discount ? discountAmount(sub, b.discount) : 0
    const total = sub - billDisc
    const paid = sale.card_amount + (sale.qr_amount ?? 0) // already paid by card or QR
    const cash = total - paid
    // a cash-only invoice may become free; a card or QR part can't be given back here
    if ((cash < 0 || (cash === 0 && paid > 0)) && !invalid) invalid = `The new total is not more than the ${sale.payment_method === 'qr_cash' ? 'QR' : 'card'} payment (${formatRs(paid)}). Void the sale and sell again instead.`
    return { rows, sub, billDisc, billD: b.discount, total, cash, invalid }
  }, [sale, lines, bill, reasons])

  const changed = Boolean(sale) && ((sale!.items ?? []).some((i) => !i.bundle_line_id && !same(lines[i.id] ?? EMPTY, itemDraft(i))) || !same(bill, billDraft(sale!)))

  async function save(then: 'none' | 'print' | 'receive') {
    if (!sale || !calc) return
    if (calc.invalid) return setError(calc.invalid)
    setBusy(true); setError(null)
    try {
      let updated = sale
      if (changed) {
        const p_lines = (sale.items ?? [])
          .filter((i) => !i.bundle_line_id && !same(lines[i.id] ?? EMPTY, itemDraft(i)))
          .map((i) => ({ sale_item_id: i.id, ...payload(lines[i.id] ?? EMPTY, reasons) }))
        const p_bill = same(bill, billDraft(sale)) ? null : payload(bill, reasons)
        const { data, error } = await supabase.rpc('adjust_sale_discounts', { p_sale_id: sale.id, p_lines, p_bill })
        if (error) throw error
        updated = data as Sale
      }
      if (then === 'receive') {
        const r = await markCashReceived([sale.id])
        toast(`Received ${formatRs(r.amount)} for #${sale.invoice_no}`)
      } else if (changed) {
        toast(`Invoice #${sale.invoice_no} is now ${formatRs(updated.total)}`)
      }
      if (then === 'print') {
        const res = await printReceipt(updated, { reprint: true })
        if (res.warning) toast(res.warning, 'info')
      }
      onDone()
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={Boolean(saleId)} onClose={onClose} size="lg"
      title={sale ? `Invoice #${sale.invoice_no} · ${sale.cashier_name}` : 'Invoice'}
      footer={sale && calc && !paying ? <>
        {isAdmin && <Button variant="ghost" className="mr-auto" disabled={busy || changed} onClick={() => setPaying(true)}>Not cash? Change payment…</Button>}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="secondary" busy={busy} disabled={!changed} onClick={() => void save('print')}>Save &amp; reprint</Button>
        <Button variant="secondary" busy={busy} disabled={!changed} onClick={() => void save('none')}>Save</Button>
        {calc.cash > 0 && <Button variant="success" busy={busy} disabled={Boolean(calc.invalid)} onClick={() => void save('receive')}>
          {changed ? 'Save & mark cash received' : 'Mark cash received'}
        </Button>}
      </> : undefined}
    >
      {loadErr && <ErrorBox>{loadErr}</ErrorBox>}
      {!sale && !loadErr && <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>}
      {sale && paying && <ChangePaymentForm sale={sale} onCancel={() => setPaying(false)} onDone={() => { onDone(); onClose() }} />}
      {sale && calc && !paying && (
        <div className="space-y-3">
          {error && <ErrorBox>{error}</ErrorBox>}
          <p className="text-sm text-slate-600">
            {sale.payment_method === 'split' ? `Split: card ${formatRs(sale.card_amount)} stays as charged; only the cash part changes.` : sale.payment_method === 'qr_cash' ? `QR ${formatRs(sale.qr_amount ?? 0)} stays as paid; only the cash part changes.` : 'Cash sale.'}
            {' '}Items, quantities and prices can't change here (void the sale for that).
          </p>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
            {calc.rows.map(({ i, gross, disc, total, d }) => (
              <li key={i.id} className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{i.name}</div>
                    <div className="text-sm text-slate-500">
                      {i.qty} × {formatRs(i.unit_price)}
                      {i.bundle_line_id && <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs font-semibold text-amber-900">in {i.bundle_name}</span>}
                    </div>
                  </div>
                  {!i.bundle_line_id && (
                    <Button size="sm" variant={d ? 'primary' : 'secondary'} onClick={() => setEditing(editing === i.id ? null : i.id)}>
                      {d ? `${isCustom(d.reasonId ?? '') ? '' : `${d.reasonName} `}${d.type === 'percent' ? (d.value === 100 ? 'free' : `${d.value}% off`) : `Rs ${d.value} off`} ✓` : 'Discount'}
                    </Button>
                  )}
                  <div className="w-28 text-right">
                    {disc > 0 && <div className="text-xs text-slate-500 line-through">{formatRs(gross)}</div>}
                    <div className="font-bold tabular-nums">{formatRs(total)}</div>
                  </div>
                </div>
                {editing === i.id && (
                  <div className="mt-3 rounded-2xl bg-slate-50 p-3">
                    <ReasonDiscountEditor custom showReasons={isAdmin} reasons={reasons} where="line" base={gross} draft={lines[i.id] ?? EMPTY}
                      onChange={(v) => setLines((x) => ({ ...x, [i.id]: v }))} />
                  </div>
                )}
              </li>
            ))}
            <li className="px-4 py-3">
              <div className="flex items-center gap-3">
                <div className="flex-1 font-semibold">Bill discount</div>
                <Button size="sm" variant={calc.billD ? 'primary' : 'secondary'} onClick={() => setEditing(editing === 'bill' ? null : 'bill')}>
                  {calc.billD ? `${calc.billD.type === 'percent' ? `${calc.billD.value}% off` : `Rs ${calc.billD.value} off`} ✓` : '+ Add bill discount'}
                </Button>
                <div className="w-28 text-right font-bold tabular-nums">{calc.billDisc ? `-${formatRs(calc.billDisc)}` : '-'}</div>
              </div>
              {editing === 'bill' && (
                <div className="mt-3 rounded-2xl bg-slate-50 p-3">
                  <ReasonDiscountEditor custom showReasons={isAdmin} reasons={reasons} where="bill" base={calc.sub} draft={bill} onChange={setBill} />
                </div>
              )}
            </li>
          </ul>
          <div className={cx('flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border px-4 py-3', changed ? 'border-teal-200 bg-teal-50' : 'border-slate-200 bg-slate-50')}>
            <span className="text-slate-700">{sale.cashier_name} hands in</span>
            {changed && sale.cash_amount !== calc.cash && <span className="text-lg text-slate-500 line-through tabular-nums">{formatRs(sale.cash_amount)}</span>}
            <span className="text-2xl font-extrabold text-teal-800 tabular-nums">{formatRs(Math.max(calc.cash, 0))}</span>
            {changed && sale.total !== calc.total && <span className="ml-auto text-sm text-teal-900">Invoice total {formatRs(sale.total)} → {formatRs(calc.total)}</span>}
          </div>
          {calc.cash === 0 && !calc.invalid && <p className="text-sm text-slate-600">This invoice becomes free. After saving it leaves the waiting list, and there is no cash to hand in.</p>}
          {sale.adjusted_at && <p className="text-xs text-slate-500">Already changed at the desk by {sale.adjusted_by_name ?? 'someone'} (original total {formatRs(sale.original_total ?? sale.total)}).</p>}
        </div>
      )}
    </Modal>
  )
}
