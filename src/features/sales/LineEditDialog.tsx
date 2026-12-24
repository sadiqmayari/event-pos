import { useEffect, useState } from 'react'
import { Button, Modal } from '../../components/ui'
import { formatRs } from '../../lib/money'
import { useCart } from './cartStore'
import { useCanDiscount, useDiscountReasons } from '../discounts/useDiscountReasons'
import { discountToDraft, draftToDiscount, ReasonDiscountEditor, type ReasonDraft } from './ReasonDiscountEditor'

export function LineEditDialog({ productId, maxQty, inStock, onClose }: { productId: string | null; maxQty: number; inStock: number; onClose: () => void }) {
  const line = useCart((s) => s.lines.find((l) => l.product_id === productId))
  const { setQty, setLineDiscount, remove } = useCart()
  const canDiscount = useCanDiscount()
  const { data: reasons = [] } = useDiscountReasons()
  const [qty, setQtyLocal] = useState(1)
  const [draft, setDraft] = useState<ReasonDraft>({ reasonId: '', value: '', note: '' })

  useEffect(() => {
    if (!line) return
    setQtyLocal(line.qty)
    setDraft(discountToDraft(line.discount))
    // only when a different line is opened
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId])

  if (!productId || !line) return null
  const gross = line.unit_price * qty
  const { discount, error } = draftToDiscount(draft, reasons, gross)
  const blocked = canDiscount && Boolean(draft.reasonId) && Boolean(error)

  function apply() {
    setQty(productId!, qty)
    if (canDiscount) setLineDiscount(productId!, discount)
    onClose()
  }

  return (
    <Modal open onClose={onClose} title={line.name} size="lg"
      footer={<>
        <Button variant="ghost" className="mr-auto text-rose-600" onClick={() => { remove(productId); onClose() }}>Remove item</Button>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={apply} disabled={blocked}>Apply</Button>
      </>}>
      <div className="space-y-5">
        <div>
          <div className="mb-2 text-sm font-medium text-slate-600">Quantity · {formatRs(line.unit_price)} each · {Math.max(0, inStock)} in stock</div>
          <div className="flex items-center gap-3">
            <Button size="lg" variant="secondary" className="w-16 text-2xl" onClick={() => setQtyLocal((q) => Math.max(1, q - 1))}>−</Button>
            <div className="w-20 text-center text-3xl font-bold tabular-nums">{qty}</div>
            <Button size="lg" variant="secondary" className="w-16 text-2xl" disabled={qty >= maxQty} onClick={() => setQtyLocal((q) => Math.min(maxQty, q + 1))}>+</Button>
            <div className="ml-auto text-right">
              <div className="text-sm text-slate-500">Line total</div>
              <div className="text-xl font-bold">{formatRs(gross)}</div>
            </div>
          </div>
        </div>
        {line.bundle ? (
          <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            Bundle: {line.bundle.components.map((c) => `${c.qty}× ${c.name}`).join(', ')}. Bundles are sold at their bundle price (no item discounts); a whole-bill discount still applies.
          </div>
        ) : canDiscount ? (
          <div>
            <div className="mb-2 text-sm font-medium text-slate-600">Discount on this item</div>
            <ReasonDiscountEditor reasons={reasons} where="line" base={gross} draft={draft} onChange={setDraft} />
          </div>
        ) : line.discount ? (
          <p className="text-sm text-slate-500">Discount: {line.discount.reasonName}</p>
        ) : null}
      </div>
    </Modal>
  )
}
