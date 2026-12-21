import { useEffect, useState } from 'react'
import { Button, Modal } from '../../components/ui'
import { useCart } from './cartStore'
import { useDiscountReasons } from '../discounts/useDiscountReasons'
import { discountToDraft, draftToDiscount, ReasonDiscountEditor, type ReasonDraft } from './ReasonDiscountEditor'

export function BillDiscountDialog({ open, subtotal, onClose }: { open: boolean; subtotal: number; onClose: () => void }) {
  const { billDiscount, setBillDiscount } = useCart()
  const { data: reasons = [] } = useDiscountReasons()
  const [draft, setDraft] = useState<ReasonDraft>({ reasonId: '', value: '', note: '' })

  useEffect(() => { if (open) setDraft(discountToDraft(billDiscount)) }, [open, billDiscount])

  const { discount, error } = draftToDiscount(draft, reasons, subtotal)

  return (
    <Modal open={open} onClose={onClose} title="Discount on whole bill" size="lg"
      footer={<>
        {billDiscount && (
          <Button variant="ghost" className="mr-auto text-rose-600" onClick={() => { setBillDiscount(null); onClose() }}>Remove discount</Button>
        )}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button disabled={Boolean(draft.reasonId) && Boolean(error)} onClick={() => { setBillDiscount(discount); onClose() }}>Apply</Button>
      </>}>
      <ReasonDiscountEditor reasons={reasons} where="bill" base={subtotal} draft={draft} onChange={setDraft} />
    </Modal>
  )
}
