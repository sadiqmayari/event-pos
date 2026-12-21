import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { Badge, Button, ErrorBox, Field, Input, Select } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import type { DiscountReason } from '../../lib/types'
import { REASONS_KEY, useDiscountReasons } from './useDiscountReasons'

type Kind = DiscountReason['kind']
type Where = DiscountReason['applies_to']
const blank = { id: '', name: '', kind: 'percent' as Kind, default_value: '', max_value: '', applies_to: 'both' as Where }

/** Settings section (admins): the only discounts cashiers can give are these reasons. */
export function DiscountReasonsAdmin() {
  const toast = useToast()
  const qc = useQueryClient()
  const { data: reasons = [] } = useDiscountReasons()
  const [form, setForm] = useState(blank)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    setError(null)
    if (!form.name.trim()) return setError('Give the reason a name, e.g. FOC or PR.')
    const row = {
      name: form.name.trim(), kind: form.kind, applies_to: form.applies_to,
      default_value: form.kind === 'free' || form.default_value === '' ? null : Number(form.default_value),
      max_value: form.kind === 'free' || form.max_value === '' ? null : Number(form.max_value),
    }
    if (form.kind === 'percent' && row.max_value != null && row.max_value > 100) return setError('A percent limit cannot be above 100.')
    setBusy(true)
    const { error } = form.id
      ? await supabase.from('discount_reasons').update(row).eq('id', form.id)
      : await supabase.from('discount_reasons').insert(row)
    setBusy(false)
    if (error) return setError(errorMessage(error))
    toast(form.id ? 'Reason saved' : 'Reason added')
    setForm(blank)
    void qc.invalidateQueries({ queryKey: REASONS_KEY })
  }

  async function toggle(r: DiscountReason) {
    const { error } = await supabase.from('discount_reasons').update({ active: !r.active }).eq('id', r.id)
    if (error) return toast(errorMessage(error), 'error')
    void qc.invalidateQueries({ queryKey: REASONS_KEY })
  }

  const describe = (r: DiscountReason) =>
    r.kind === 'free' ? 'item becomes free'
      : `${r.kind === 'percent' ? 'percent' : 'Rs amount'}${r.default_value != null ? `, default ${r.kind === 'percent' ? `${r.default_value}%` : formatRs(r.default_value)}` : ''}${r.max_value != null ? `, max ${r.kind === 'percent' ? `${r.max_value}%` : formatRs(r.max_value)}` : ''}`

  return (
    <section className="space-y-4 rounded-2xl border border-line bg-white shadow-card p-4 sm:p-5">
      <h2 className="text-lg font-bold">Discount reasons</h2>
      <p className="text-sm text-slate-600">
        Discounts can only be given under one of these reasons, always with a note. Switch discounting on for a user on the <b>Staff</b> page (admins can always discount).
      </p>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {reasons.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <b>{r.name}</b>
            <span className="text-sm text-slate-600">{describe(r)} · {r.applies_to === 'both' ? 'items or bill' : r.applies_to === 'line' ? 'items only' : 'bill only'}</span>
            {!r.active && <Badge tone="red">off</Badge>}
            <span className="ml-auto flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setForm({ id: r.id, name: r.name, kind: r.kind, applies_to: r.applies_to, default_value: r.default_value == null ? '' : String(r.default_value), max_value: r.max_value == null ? '' : String(r.max_value) })}>Edit</Button>
              <Button size="sm" variant="secondary" onClick={() => void toggle(r)}>{r.active ? 'Switch off' : 'Switch on'}</Button>
            </span>
          </li>
        ))}
        {reasons.length === 0 && <li className="px-3 py-3 text-slate-500">No reasons yet.</li>}
      </ul>

      <div className="space-y-3 rounded-xl bg-slate-50 p-3">
        <div className="font-semibold">{form.id ? `Edit “${form.name}”` : 'Add a reason'}</div>
        {error && <ErrorBox>{error}</ErrorBox>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Staff" /></Field>
          <Field label="Type">
            <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })}>
              <option value="free">Free (FOC)</option>
              <option value="percent">Percent</option>
              <option value="amount">Rs amount</option>
            </Select>
          </Field>
          <Field label="Used on">
            <Select value={form.applies_to} onChange={(e) => setForm({ ...form, applies_to: e.target.value as Where })}>
              <option value="both">Items or whole bill</option>
              <option value="line">Single items only</option>
              <option value="bill">Whole bill only</option>
            </Select>
          </Field>
          <Field label="Default value"><Input inputMode="numeric" disabled={form.kind === 'free'} value={form.default_value} onChange={(e) => setForm({ ...form, default_value: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Maximum (blank = none)"><Input inputMode="numeric" disabled={form.kind === 'free'} value={form.max_value} onChange={(e) => setForm({ ...form, max_value: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        </div>
        <div className="flex gap-2">
          <Button busy={busy} onClick={() => void save()}>{form.id ? 'Save reason' : 'Add reason'}</Button>
          {form.id && <Button variant="ghost" onClick={() => setForm(blank)}>Cancel</Button>}
        </div>
      </div>
    </section>
  )
}
