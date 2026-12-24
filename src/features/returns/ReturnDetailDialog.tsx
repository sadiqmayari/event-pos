import { useState } from 'react'
import { Badge, Button, ErrorBox, Modal, Spinner } from '../../components/ui'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { formatDateTime } from '../../lib/time'
import { REFUND_LABEL } from '../../lib/types'
import { printReturn, usePrinterConfig } from '../receipts/printer'
import { buildReturnSlip } from '../receipts/receiptModel'
import { ReceiptView } from '../receipts/ReceiptView'
import { useSettings } from '../settings/useSettings'
import { useReturn } from './useReturns'

export function ReturnDetailDialog({ returnId, onClose, onOpenSale }: { returnId: string; onClose: () => void; onOpenSale: (saleId: string) => void }) {
  const { data: r, error } = useReturn(returnId)
  const { data: settings } = useSettings()
  const paper = usePrinterConfig((s) => s.paper)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  async function print() {
    if (!r) return
    setBusy(true); setNote(null)
    try {
      const p = await printReturn(r, { reprint: true })
      setNote(p.warning ?? 'Return slip printed.')
    } catch (e) { setNote(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Modal open onClose={onClose} size="lg" title={r ? `Return R-${r.return_no}` : 'Return'}
      footer={r && <><Button variant="secondary" onClick={onClose}>Close</Button><Button busy={busy} onClick={() => void print()}>Reprint slip</Button></>}>
      {error ? <ErrorBox>{errorMessage(error)}</ErrorBox> : !r ? <Spinner /> : (
        <div className="grid gap-6 md:grid-cols-[1fr_auto]">
          <div className="space-y-3">
            <button type="button" onClick={() => onOpenSale(r.sale_id)} className="flex w-full items-center justify-between rounded-xl border-2 border-teal-200 bg-teal-50 px-4 py-3 text-left">
              <span><span className="block text-xs text-teal-800">Returned from</span><span className="text-lg font-extrabold">Invoice #{r.invoice_no}</span></span>
              <span className="text-sm font-semibold text-teal-700">Open ›</span>
            </button>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">Date</dt><dd>{formatDateTime(r.created_at)}</dd>
              <dt className="text-slate-500">Made by</dt><dd>{r.created_by_name}</dd>
              <dt className="text-slate-500">Refund</dt><dd className="font-bold">{formatRs(r.total)} · {REFUND_LABEL[r.refund_method]}{r.refund_ref && ` (${r.refund_ref})`}</dd>
              <dt className="text-slate-500">Reason</dt><dd>{r.reason}</dd>
            </dl>
            <ul className="divide-y divide-slate-100 rounded-xl border border-line text-sm">
              {r.items.map((i) => (
                <li key={i.id} className="flex items-center gap-2 px-3 py-2">
                  <span className="flex-1"><b>{i.qty} x {i.name}</b>{i.bundle_name && <span className="block text-xs text-slate-500">in {i.bundle_name}</span>}</span>
                  <Badge tone={i.damaged ? 'red' : 'green'}>{i.damaged ? 'Damaged' : 'Back to stock'}</Badge>
                  <span className="w-20 text-right font-semibold tabular-nums">{formatRs(i.amount)}</span>
                </li>
              ))}
            </ul>
            {note && <p className="text-sm text-slate-600">{note}</p>}
          </div>
          <div className="rounded-xl bg-slate-200 p-3">
            <div className="mx-auto w-fit bg-white px-[2mm] shadow"><ReceiptView doc={buildReturnSlip(r, settings, { reprint: true })} paper={paper} /></div>
          </div>
        </div>
      )}
    </Modal>
  )
}
