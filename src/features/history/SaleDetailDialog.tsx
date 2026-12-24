import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../auth/AuthProvider'
import { Badge, Button, ErrorBox, Field, Modal, Spinner, Textarea } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { PAYMENT_LABEL } from '../../lib/types'
import { formatDateTime } from '../../lib/time'
import { buildReceipt } from '../receipts/receiptModel'
import { ReceiptView } from '../receipts/ReceiptView'
import { usePrinterConfig } from '../receipts/printer'
import { runPrint, type PrintStatus } from '../sales/PaymentDialog'
import { useSettings } from '../settings/useSettings'
import { useCurrentEvent } from '../events/useEvents'
import { ChangePaymentForm } from './ChangePaymentForm'
import { useReturnsOfSale } from '../returns/useReturns'
import { returnedItemsText } from '../returns/ReturnsTable'
import { useSale } from './useSales'

export function SaleDetailDialog({ saleId, onClose, onCreateReturn, onOpenReturn }: {
  saleId: string | null; onClose: () => void; onCreateReturn?: (saleId: string) => void; onOpenReturn?: (returnId: string) => void
}) {
  const { isAdmin } = useAuth()
  const { data: sale, isLoading, error } = useSale(saleId)
  const { data: returns } = useReturnsOfSale(sale)
  const { data: settings } = useSettings()
  const paper = usePrinterConfig((s) => s.paper)
  const qc = useQueryClient()
  const toast = useToast()
  const [print, setPrint] = useState<PrintStatus>({ state: 'idle' })
  const { event } = useCurrentEvent()
  const [voiding, setVoiding] = useState(false)
  const [paying, setPaying] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [voidError, setVoidError] = useState<string | null>(null)

  function close() { setVoiding(false); setPaying(false); setReason(''); setVoidError(null); setPrint({ state: 'idle' }); onClose() }

  async function doVoid() {
    if (!sale) return
    setBusy(true)
    setVoidError(null)
    const { error } = await supabase.rpc('void_sale', { p_sale_id: sale.id, p_reason: reason })
    setBusy(false)
    if (error) return setVoidError(errorMessage(error))
    toast(`Invoice #${sale.invoice_no} voided — stock restored`)
    setVoiding(false)
    await qc.invalidateQueries({ queryKey: ['sales'] })
  }

  if (!saleId) return null
  return (
    <Modal open onClose={close} size="lg" title={sale ? `Invoice #${sale.invoice_no}` : 'Sale'}
      footer={sale && !voiding && !paying ? <>
        {isAdmin && sale.status === 'completed' && !sale.returns_count && (
          <Button variant="ghost" className="mr-auto text-rose-600" onClick={() => setVoiding(true)}>Void / refund…</Button>
        )}
        {isAdmin && sale.status === 'completed' && sale.event_id === event?.id && (
          <Button variant="secondary" onClick={() => { setPrint({ state: 'idle' }); setPaying(true) }}>Change payment…</Button>
        )}
        {isAdmin && onCreateReturn && sale.status === 'completed' && sale.event_id === event?.id && (
          <Button variant="secondary" onClick={() => { const id = sale.id; close(); onCreateReturn(id) }}>Create return…</Button>
        )}
        <Button variant="secondary" className="max-sm:hidden" onClick={close}>Close</Button>
        <Button busy={print.state === 'printing'} onClick={() => void runPrint(sale, true, setPrint)}>Reprint receipt</Button>
      </> : undefined}>
      {isLoading ? <Spinner /> : error ? <ErrorBox>{errorMessage(error)}</ErrorBox> : sale && (
        <div className="grid gap-6 md:grid-cols-[1fr_auto]">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {sale.status === 'voided' ? <Badge tone="red">Voided</Badge> : <Badge tone="green">Completed</Badge>}
              <Badge tone="slate">{PAYMENT_LABEL[sale.payment_method]}</Badge>
              {sale.synced_from_offline && <Badge tone="amber">Synced from offline</Badge>}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">Date</dt><dd>{formatDateTime(sale.created_at)}</dd>
              <dt className="text-slate-500">Cashier</dt><dd>{sale.cashier_name}</dd>
              <dt className="text-slate-500">Items</dt><dd>{sale.items_count}</dd>
              <dt className="text-slate-500">Total</dt><dd className="font-bold">{formatRs(sale.total)}</dd>
              {sale.status === 'completed' && sale.cash_amount > 0 && <><dt className="text-slate-500">Cash handed in</dt><dd>{sale.cash_received_at ? `${formatDateTime(sale.cash_received_at)} to ${sale.cash_received_by_name ?? 'the desk'}` : 'Not yet'}</dd></>}
              {sale.adjusted_at && <><dt className="text-slate-500">Changed at desk</dt><dd>{formatDateTime(sale.adjusted_at)} by {sale.adjusted_by_name} (was {formatRs(sale.original_total ?? 0)})</dd></>}
              {sale.device_id && <><dt className="text-slate-500">Device</dt><dd>{sale.device_id}</dd></>}
            </dl>
            {(sale.returns_count ?? 0) > 0 && (
              <div className="rounded-xl border-2 border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                <p className="font-bold">Returned: {formatRs(sale.returned_total ?? 0)}</p>
                <ul className="mt-1 space-y-1">
                  {(returns ?? []).map((r) => (
                    <li key={r.id}>
                      <button type="button" disabled={!onOpenReturn} className="text-left enabled:underline" onClick={() => { close(); onOpenReturn?.(r.id) }}>
                        <b>R-{r.return_no}</b> · {returnedItemsText(r)} · {formatRs(r.total)}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {sale.status === 'voided' && (
              <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">
                Voided by <b>{sale.voided_by_name}</b> on {sale.voided_at && formatDateTime(sale.voided_at)}<br />
                Reason: {sale.void_reason}
              </div>
            )}
            {paying && <ChangePaymentForm sale={sale} onCancel={() => setPaying(false)} onDone={() => setPaying(false)} />}
            {voiding && (
              <div className="space-y-3 rounded-xl border-2 border-rose-200 p-4">
                <p className="font-semibold text-rose-800">
                  Void invoice #{sale.invoice_no} ({formatRs(sale.total)})? All {sale.items_count} item(s) go back into stock.
                  Refund the customer {sale.payment_method === 'card' ? 'on the card machine' : sale.payment_method === 'qr' ? `${formatRs(sale.total)} (paid by QR: send it back to their account)` : sale.payment_method === 'split' ? `${formatRs(sale.cash_amount)} cash + ${formatRs(sale.card_amount)} on the card machine` : sale.payment_method === 'qr_cash' ? `${formatRs(sale.cash_amount)} cash + ${formatRs(sale.qr_amount ?? 0)} back to their account (paid by QR)` : `${formatRs(sale.cash_amount)} in cash`}.
                </p>
                {voidError && <ErrorBox>{voidError}</ErrorBox>}
                <Field label="Reason *"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer returned items" /></Field>
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" onClick={() => setVoiding(false)}>Cancel</Button>
                  <Button variant="danger" busy={busy} disabled={!reason.trim()} onClick={() => void doVoid()}>Void sale</Button>
                </div>
              </div>
            )}
            {print.state === 'done' && <p className={print.warning ? 'text-sm text-amber-700' : 'text-sm text-emerald-700'}>{print.warning ?? 'Receipt reprinted.'}</p>}
          </div>
          <div className="rounded-xl bg-slate-200 p-3">
            <div className="mx-auto w-fit bg-white px-[2mm] shadow"><ReceiptView doc={buildReceipt(sale, settings, { reprint: true })} paper={paper} /></div>
          </div>
        </div>
      )}
    </Modal>
  )
}
