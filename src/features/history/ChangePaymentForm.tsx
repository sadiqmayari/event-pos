import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, cx, ErrorBox, Field, Input } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { isPartCash, PAYMENT_LABEL, type PaymentMethod, type Sale } from '../../lib/types'
import { HANDOVER_KEY } from '../collect/useHandover'

/** Admin: correct how an invoice was paid (saved as Cash in a rush, but it was QR). The total never changes. */
export function ChangePaymentForm({ sale, onCancel, onDone }: { sale: Sale; onCancel: () => void; onDone: (updated: Sale) => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [part, setPart] = useState('')
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const two = method !== null && isPartCash(method)
  const partName = method === 'split' ? 'Card' : 'QR'
  const partN = Number(part || 0)
  const partOk = !two || (partN > 0 && partN < sale.total)
  const cash = method === 'cash' ? sale.total : two ? sale.total - partN : 0

  async function save() {
    if (!method || !partOk) return
    setBusy(true); setError(null)
    const { data, error } = await supabase.rpc('change_sale_payment', { p_sale_id: sale.id, p_method: method, p_part: two ? partN : null, p_ref: ref })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    toast(`Invoice #${sale.invoice_no} is now ${PAYMENT_LABEL[method]}`)
    void qc.invalidateQueries({ queryKey: ['sales'] })
    void qc.invalidateQueries({ queryKey: HANDOVER_KEY })
    onDone(data as Sale)
  }

  return (
    <div className="space-y-3 rounded-xl border-2 border-teal-200 p-4">
      <p className="font-semibold">How was #{sale.invoice_no} ({formatRs(sale.total)}) really paid?</p>
      <p className="text-sm text-slate-600">Saved as <b>{PAYMENT_LABEL[sale.payment_method]}</b>. Total, items and stock stay the same.</p>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {(Object.keys(PAYMENT_LABEL) as PaymentMethod[]).filter((m) => m !== sale.payment_method || isPartCash(m)).map((m) => (
          <button key={m} type="button" aria-pressed={method === m} onClick={() => { setMethod(m); setPart(''); setRef(''); setError(null) }}
            className={cx('h-12 rounded-xl border-2 px-2 text-sm font-bold', method === m ? 'border-teal-700 bg-teal-700 text-white' : 'border-line bg-white text-slate-700 hover:border-slate-300')}>
            {PAYMENT_LABEL[m]}
          </button>
        ))}
      </div>
      {two && (
        <Field label={`${partName} amount *`}>
          <Input autoFocus inputMode="numeric" value={part} onChange={(e) => setPart(e.target.value.replace(/\D/g, ''))} placeholder={`Less than ${formatRs(sale.total)}`} />
        </Field>
      )}
      {method && method !== 'cash' && (
        <Field label="Reference (optional)"><Input value={ref} maxLength={30} onChange={(e) => setRef(e.target.value)} /></Field>
      )}
      {method && partOk && (
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
          {cash > 0 ? <>Cash for this invoice: <b>{formatRs(cash)}</b> (was {formatRs(sale.cash_amount)}).</> : <>No cash to hand in for this invoice.</>}
          {sale.cash_received_at && cash < sale.cash_amount && <b className="block text-amber-800">{formatRs(sale.cash_amount)} was already marked as received. Check the cash at the desk.</b>}
          {sale.cash_received_at && cash > sale.cash_amount && <b className="block text-amber-800">The cash will need to be marked as received again.</b>}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button busy={busy} disabled={!method || !partOk} onClick={() => void save()}>{method ? `Change to ${PAYMENT_LABEL[method]}` : 'Change payment'}</Button>
      </div>
    </div>
  )
}
