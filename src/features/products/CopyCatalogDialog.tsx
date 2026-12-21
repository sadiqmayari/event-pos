import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/errors'
import { Button, ErrorBox, Field, Modal, Select } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { useCurrentEvent, useEvents } from '../events/useEvents'
import { PRODUCTS_KEY } from './useProducts'
import { BUNDLES_KEY } from '../bundles/useBundles'

interface Result { products: number; skipped: number; bundles: number }

/** Admin: add a past event's products (stock 0) and bundles to the open event. */
export function CopyCatalogDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const { event } = useCurrentEvent()
  const { data: events = [] } = useEvents()
  const past = events.filter((e) => e.id !== event?.id)
  const [from, setFrom] = useState('')
  const [withBundles, setWithBundles] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setFrom(past[0]?.id ?? '')
    setWithBundles(true)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, past.length])

  async function copy() {
    if (!from) return setError('Choose an event to copy from.')
    setBusy(true)
    setError(null)
    const { data, error } = await supabase.rpc('copy_catalog_from', { p_from: from, p_with_bundles: withBundles })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    const r = data as Result
    await Promise.all([qc.invalidateQueries({ queryKey: PRODUCTS_KEY }), qc.invalidateQueries({ queryKey: BUNDLES_KEY })])
    toast(r.products || r.bundles
      ? `Added ${r.products} product${r.products === 1 ? '' : 's'}${withBundles ? ` and ${r.bundles} bundle${r.bundles === 1 ? '' : 's'}` : ''}${r.skipped ? ` (${r.skipped} already here, skipped)` : ''}`
      : 'Nothing new to add: every product is already here')
    onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Copy products from a past event"
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => void copy()} busy={busy} disabled={!past.length}>Copy products</Button>
      </>}
    >
      <div className="space-y-4">
        {error && <ErrorBox>{error}</ErrorBox>}
        {!past.length ? (
          <p className="text-slate-600">There are no past events to copy from yet.</p>
        ) : <>
          <p className="text-slate-600">
            Adds the products of the chosen event to <b>{event?.name ?? 'the open event'}</b> with the same name, SKU, category and price.
            Stock starts at <b>0</b>, so add stock afterwards. Products already here (same SKU, or same name if there is no SKU) are skipped.
          </p>
          <Field label="Copy from">
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>
              {past.map((e) => <option key={e.id} value={e.id}>{e.name}{e.start_date ? ` (${e.start_date})` : ''}{e.status === 'open' ? '' : ' - closed'}</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-3">
            <input type="checkbox" className="size-6 accent-teal-700" checked={withBundles} onChange={(e) => setWithBundles(e.target.checked)} />
            <span className="font-medium">Also copy bundles</span>
          </label>
        </>}
      </div>
    </Modal>
  )
}
