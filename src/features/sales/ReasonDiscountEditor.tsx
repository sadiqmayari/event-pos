import { NumPad } from '../../components/NumPad'
import { cx, Input } from '../../components/ui'
import { formatRs } from '../../lib/money'
import { discountAmount, type Discount } from '../../lib/pricing'
import type { DiscountReason } from '../../lib/types'

export interface ReasonDraft { reasonId: string; value: string; note: string }

/** Collect-cash desk: a plain Rs or % discount with no reason (note optional). */
export const CUSTOM_RS = 'custom:amount'
export const CUSTOM_PCT = 'custom:percent'
export const DESK_DISCOUNT = 'Desk discount'
export const isCustom = (id: string) => id === CUSTOM_RS || id === CUSTOM_PCT

/** Turns a draft into a cart discount, or explains what is missing. */
export function draftToDiscount(draft: ReasonDraft, reasons: DiscountReason[], base: number): { discount: Discount | null; error: string | null } {
  if (!draft.reasonId) return { discount: null, error: null }
  if (isCustom(draft.reasonId)) {
    const type = draft.reasonId === CUSTOM_PCT ? 'percent' : 'amount'
    const v = Number(draft.value || 0)
    if (!v) return { discount: null, error: `Enter the ${type === 'percent' ? 'percent' : 'amount'}.` }
    if (type === 'percent' && v > 100) return { discount: null, error: 'Percent cannot be more than 100.' }
    const d: Discount = { type, value: v, reasonId: draft.reasonId, reasonName: DESK_DISCOUNT, note: draft.note.trim() || undefined }
    if (discountAmount(base, d) > base) return { discount: null, error: 'Discount is more than the amount.' }
    return { discount: d, error: null }
  }
  const r = reasons.find((x) => x.id === draft.reasonId)
  if (!r) return { discount: null, error: 'Choose a reason.' }
  const note = draft.note.trim()
  if (r.kind === 'free') {
    return note.length < 2 ? { discount: null, error: 'Write a note.' }
      : { discount: { type: 'percent', value: 100, reasonId: r.id, reasonName: r.name, note }, error: null }
  }
  const v = Number(draft.value || 0)
  if (!v) return { discount: null, error: `Enter the ${r.kind === 'percent' ? 'percent' : 'amount'}.` }
  if (r.max_value != null && v > r.max_value) return { discount: null, error: `${r.name} allows at most ${r.kind === 'percent' ? `${r.max_value}%` : formatRs(r.max_value)}.` }
  if (r.kind === 'percent' && v > 100) return { discount: null, error: 'Percent cannot be more than 100.' }
  const d: Discount = { type: r.kind, value: v, reasonId: r.id, reasonName: r.name, note }
  if (discountAmount(base, d) > base) return { discount: null, error: 'Discount is more than the amount.' }
  if (note.length < 2) return { discount: null, error: 'Write a note.' }
  return { discount: d, error: null }
}

export function discountToDraft(d: Discount | null | undefined): ReasonDraft {
  return { reasonId: d?.reasonId ?? '', value: d && d.type !== 'percent' ? String(d.value) : d && d.value !== 100 ? String(d.value) : '', note: d?.note ?? '' }
}

/** Pick a reason (FOC, PR…), set the value where it has one, and write the required note. */
export function ReasonDiscountEditor({ reasons, where, base, draft, onChange, custom = false, showReasons = true }: {
  reasons: DiscountReason[]
  where: 'line' | 'bill'
  base: number
  draft: ReasonDraft
  onChange: (d: ReasonDraft) => void
  /** Offer plain "Rs off" / "% off" buttons (Collect-cash desk). */
  custom?: boolean
  /** Offer the admin's discount reasons (PR, FOC...). */
  showReasons?: boolean
}) {
  const usable = showReasons ? reasons.filter((r) => r.active && (r.applies_to === 'both' || r.applies_to === where)) : []
  const r = usable.find((x) => x.id === draft.reasonId)
  const { discount, error } = draftToDiscount(draft, reasons, base)
  const amount = discount ? discountAmount(base, discount) : 0
  if (custom) return <CustomOrReason usable={usable} base={base} draft={draft} onChange={onChange} discount={discount} error={error} amount={amount} />

  if (!usable.length) return <p className="text-slate-500">No discount reasons are set up for {where === 'line' ? 'items' : 'the whole bill'}. An admin adds them in Settings.</p>

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => onChange({ reasonId: '', value: '', note: '' })}
          className={cx('h-11 rounded-xl border-2 px-4 font-semibold', !draft.reasonId ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-200 bg-white text-slate-600')}>
          No discount
        </button>
        {usable.map((x) => (
          <button key={x.id} type="button"
            onClick={() => onChange({ reasonId: x.id, value: x.kind === 'free' ? '' : x.default_value != null ? String(x.default_value) : '', note: draft.reasonId === x.id ? draft.note : '' })}
            className={cx('h-11 rounded-xl border-2 px-4 font-semibold', draft.reasonId === x.id ? 'border-teal-700 bg-teal-50 text-teal-800' : 'border-slate-200 bg-white text-slate-700')}>
            {x.name}
            <span className="ml-1 text-xs font-normal text-slate-500">{x.kind === 'free' ? 'free' : x.kind === 'percent' ? '%' : 'Rs'}</span>
          </button>
        ))}
      </div>

      {r && (
        <>
          {r.kind !== 'free' && (
            <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
              <div className="rounded-xl bg-slate-100 px-4 py-3 text-right">
                <div className="text-3xl font-bold tabular-nums">{r.kind === 'amount' ? `Rs ${draft.value || '0'}` : `${draft.value || '0'}%`}</div>
                <div className="text-sm text-slate-500">{r.max_value != null ? `max ${r.kind === 'percent' ? `${r.max_value}%` : formatRs(r.max_value)}` : 'no limit'}</div>
              </div>
              <NumPad value={draft.value} onChange={(v) => onChange({ ...draft, value: v })} maxLength={r.kind === 'percent' ? 3 : 7} />
            </div>
          )}
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">Note (required) — who / why, e.g. “Blogger Ali, Insta post”</span>
            <Input value={draft.note} maxLength={200} onChange={(e) => onChange({ ...draft, note: e.target.value })} />
          </label>
          <div className={cx('rounded-xl px-4 py-2 text-sm', error ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800')}>
            {error ?? `${r.name}: ${formatRs(amount)} off ${formatRs(base)} → ${formatRs(base - amount)}`}
          </div>
        </>
      )}
    </div>
  )
}

/** Desk editor: "Rs off" / "% off" first, then (admins only) the discount reasons. */
function CustomOrReason({ usable, base, draft, onChange, discount, error, amount }: {
  usable: DiscountReason[]; base: number; draft: ReasonDraft; onChange: (d: ReasonDraft) => void
  discount: Discount | null; error: string | null; amount: number
}) {
  const r = usable.find((x) => x.id === draft.reasonId)
  const custom = isCustom(draft.reasonId)
  const pct = draft.reasonId === CUSTOM_PCT || r?.kind === 'percent'
  const pick = (id: string, value = '') => onChange({ reasonId: id, value, note: draft.note })
  const chip = (on: boolean) => cx('h-12 rounded-xl border-2 px-4 font-semibold', on ? 'border-teal-700 bg-teal-50 text-teal-800' : 'border-slate-200 bg-white text-slate-700')
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => onChange({ reasonId: '', value: '', note: '' })}
          className={cx('h-12 rounded-xl border-2 px-4 font-semibold', !draft.reasonId ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-200 bg-white text-slate-600')}>
          No discount
        </button>
        <button type="button" className={chip(draft.reasonId === CUSTOM_RS)} onClick={() => pick(CUSTOM_RS, draft.reasonId === CUSTOM_PCT ? '' : draft.value)}>Rs off</button>
        <button type="button" className={chip(draft.reasonId === CUSTOM_PCT)} onClick={() => pick(CUSTOM_PCT, draft.reasonId === CUSTOM_RS ? '' : draft.value)}>% off</button>
        {usable.length > 0 && <span className="self-center px-1 text-xs text-slate-400">admin:</span>}
        {usable.map((x) => (
          <button key={x.id} type="button" className={chip(draft.reasonId === x.id)}
            onClick={() => onChange({ reasonId: x.id, value: x.kind === 'free' ? '' : x.default_value != null ? String(x.default_value) : '', note: draft.reasonId === x.id ? draft.note : '' })}>
            {x.name}<span className="ml-1 text-xs font-normal text-slate-500">{x.kind === 'free' ? 'free' : x.kind === 'percent' ? '%' : 'Rs'}</span>
          </button>
        ))}
      </div>
      {(custom || r) && (
        <>
          {(custom || r?.kind !== 'free') && (
            <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
              <div className="rounded-xl bg-slate-100 px-4 py-3 text-right">
                <div className="text-3xl font-bold tabular-nums">{pct ? `${draft.value || '0'}%` : `Rs ${draft.value || '0'}`}</div>
                <div className="text-sm text-slate-500">of {formatRs(base)}{r?.max_value != null ? ` · max ${r.kind === 'percent' ? `${r.max_value}%` : formatRs(r.max_value)}` : ''}</div>
              </div>
              <NumPad value={draft.value} onChange={(v) => onChange({ ...draft, value: v })} maxLength={pct ? 3 : 7} />
            </div>
          )}
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{custom ? 'Note (optional)' : 'Note (required) — who / why'}</span>
            <Input value={draft.note} maxLength={200} onChange={(e) => onChange({ ...draft, note: e.target.value })} placeholder={custom ? 'e.g. regular customer, bargained' : ''} />
          </label>
          <div className={cx('rounded-xl px-4 py-2 text-sm', error ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800')}>
            {error ?? `${discount?.reasonName ?? ''}: ${formatRs(amount)} off ${formatRs(base)} → ${formatRs(base - amount)}`}
          </div>
        </>
      )}
    </div>
  )
}
