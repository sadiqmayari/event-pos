import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { supabase } from '../../lib/supabase'
import { Button, cx, ErrorBox, Field, Input, Modal, Select, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { formatDateTime, formatDayKey, formatTime, localDateKey, userTimeZone } from '../../lib/time'

interface Drawer {
  opening_float: number; carried?: boolean; cash_sales: number; cash_invoices: number; cash_refunds: number; floats_out?: number
  waiting?: number; waiting_invoices?: number
  /** before anything was handed over */
  expected: number
  handed_over: number
  /** in the drawer now: expected − handed over + the counted difference */
  left: number
  count: { counted: number; difference: number; at: string; by: string | null; notes: string | null; handed_since: number; moved_since: number } | null
}
interface Handover { id: string; day: string; amount: number; paid_to: string; notes: string | null; recorded_by_name: string | null; created_at: string; cancelled_at: string | null; cancelled_by_name: string | null; cancel_reason: string | null }
interface SavedCount { id: number; day: string; expected_cash: number; counted_cash: number; handed_over: number; difference: number; notes: string | null; counted_by_name: string | null; created_at: string }

const overShort = (d: number) => (d === 0 ? 'Balanced' : d > 0 ? `${formatRs(d)} over` : `${formatRs(-d)} short`)
const tone = (d: number) => (d === 0 ? 'text-emerald-700' : d > 0 ? 'text-sky-700' : 'text-rose-700')

/** The main table's cash for a day: what should be there, the count, and who took cash out. What is left opens the next day. */
export function DrawerCash({ days, defaultDay, eventId, readOnly }: { days: string[]; defaultDay: string; eventId: string | null; readOnly: boolean }) {
  const [day, setDay] = useState(defaultDay)
  const [again, setAgain] = useState(false)
  const [handing, setHanding] = useState(false)
  const [cancelling, setCancelling] = useState<Handover | null>(null)
  const [showCounts, setShowCounts] = useState(false)

  const q = useQuery({
    queryKey: ['sales', 'report', 'expected', eventId, day],
    enabled: Boolean(eventId),
    refetchInterval: 30_000, // cash is marked received on other devices
    queryFn: async () => {
      const { data, error } = await supabase.rpc('expected_cash', { p_day: day, p_tz: userTimeZone, p_event: eventId })
      if (error) throw error
      return data as Drawer
    },
  })
  const handovers = useQuery({
    queryKey: ['sales', 'report', 'handovers', eventId],
    enabled: Boolean(eventId),
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('cash_handovers').select('*').eq('event_id', eventId!).order('created_at', { ascending: false })
      if (error) throw error
      return data as Handover[]
    },
  })
  const counts = useQuery({
    queryKey: ['sales', 'report', 'counts', eventId],
    enabled: Boolean(eventId),
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('cash_counts').select('*').eq('event_id', eventId!).order('id', { ascending: false }).limit(30)
      if (error) throw error
      return data as SavedCount[]
    },
  })
  const d = q.data
  const c = d?.count
  const today = localDateKey()
  const out = (handovers.data ?? []).filter((h) => h.day === day)
  const saved = counts.data ?? []

  return (
    <section className="space-y-3 rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
      <div className="flex items-center gap-2">
        <h2 className="mr-auto text-lg font-bold">End-of-day cash count</h2>
        <Select className="w-auto" value={day} onChange={(e) => { setDay(e.target.value); setAgain(false) }}>
          {days.map((x) => <option key={x} value={x}>{formatDayKey(x)}</option>)}
        </Select>
      </div>
      {q.error ? <ErrorBox>{errorMessage(q.error)}</ErrorBox> : !d ? <Spinner /> : <>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-xl bg-slate-50 p-3">
          <Line label={d.carried ? 'Opening cash (left from the day before)' : 'Opening cash'} value={formatRs(d.opening_float)} />
          <Line label={`+ Cash received from cashiers (${d.cash_invoices} invoice${d.cash_invoices === 1 ? '' : 's'})`} value={formatRs(d.cash_sales)} />
          {d.cash_refunds > 0 && <Line label="− Cash refunds" value={formatRs(d.cash_refunds)} />}
          {(d.floats_out ?? 0) !== 0 && <Line label={d.floats_out! > 0 ? '− Float with cashiers' : '+ Float given back'} value={formatRs(Math.abs(d.floats_out!))} />}
          <dt className="font-bold">Expected{d.handed_over > 0 && ' (before handing over)'}</dt><dd className="text-right text-xl font-bold tabular-nums">{formatRs(d.expected)}</dd>
        </dl>
        {(d.waiting ?? 0) > 0 && (
          <Link to="/collect" className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            <span>Still with cashiers, <b>not counted</b> above ({d.waiting_invoices} invoice{d.waiting_invoices === 1 ? '' : 's'})</span>
            <b className="whitespace-nowrap tabular-nums">{formatRs(d.waiting!)} ›</b>
          </Link>
        )}

        {c && !again && (
          <div className="rounded-xl border-2 border-emerald-300 bg-emerald-50 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-bold text-emerald-900">Counted ✓ {localDateKey(new Date(c.at)) === day ? formatTime(c.at) : formatDateTime(c.at)}{c.by && ` · ${c.by}`}</span>
              <span className={cx('font-extrabold', tone(c.difference))}>{overShort(c.difference)}</span>
            </div>
            <div className="text-sm text-slate-700">Counted {formatRs(c.counted)}{c.notes && ` · ${c.notes}`}</div>
            {c.moved_since !== 0 && (
              <div className="mt-2 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-950">
                Since this count, <b>{formatRs(Math.abs(c.moved_since))}</b> {c.moved_since > 0 ? 'more came in' : 'went out (refund, float or a changed invoice)'}. Count again if you want to check it.
              </div>
            )}
          </div>
        )}
        {(!c || again) && !readOnly && <CountForm key={day} day={day} drawer={d} onDone={() => setAgain(false)} onCancel={again ? () => setAgain(false) : undefined} />}

        {out.length > 0 && (
          <div className="rounded-xl border border-line">
            <h3 className="px-3 pt-2 text-sm font-semibold text-slate-600">Cash handed over</h3>
            <ul className="divide-y divide-slate-100 text-sm">
              {out.map((h) => (
                <li key={h.id} className={cx('flex items-center gap-3 px-3 py-2', h.cancelled_at && 'text-slate-400')}>
                  <span className="min-w-0 flex-1">
                    <b className={cx(h.cancelled_at && 'line-through')}>{h.paid_to}</b>
                    <span className="block text-xs text-slate-500">{formatDateTime(h.created_at)} · by {h.recorded_by_name}{h.notes && ` · ${h.notes}`}</span>
                    {h.cancelled_at && <span className="block text-xs">Cancelled by {h.cancelled_by_name}: {h.cancel_reason}</span>}
                  </span>
                  <b className={cx('tabular-nums', h.cancelled_at && 'line-through')}>{formatRs(h.amount)}</b>
                  {!h.cancelled_at && !readOnly && <Button size="sm" variant="ghost" onClick={() => setCancelling(h)}>Cancel…</Button>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {(c || d.handed_over > 0) && !again && (
          <div className="flex items-center justify-between rounded-xl bg-teal-50 px-3 py-3 ring-1 ring-teal-200">
            <span className="font-bold text-teal-900">{day === today ? 'Left in the drawer now' : 'Left in the drawer'}<span className="block text-xs font-normal">Opening cash for the next day</span></span>
            <span className="text-2xl font-extrabold tabular-nums">{formatRs(d.left)}</span>
          </div>
        )}
        {!readOnly && !again && (
          <div className="flex flex-wrap gap-2">
            {d.left > 0 && day <= today && <Button variant={c ? 'primary' : 'secondary'} onClick={() => setHanding(true)}>Hand over cash…</Button>}
            {c && <Button variant="secondary" onClick={() => setAgain(true)}>Count again</Button>}
          </div>
        )}
      </>}

      {saved.length > 0 && (
        <div>
          <button type="button" className="text-sm font-semibold text-teal-700" onClick={() => setShowCounts((x) => !x)}>{showCounts ? '▲ Hide' : '▼ Show'} all saved counts ({saved.length})</button>
          {showCounts && (
            <ul className="mt-1 divide-y divide-slate-100 text-sm">
              {saved.map((x) => (
                <li key={x.id} className="py-2">
                  {formatDayKey(x.day)} · {x.counted_by_name} · {formatDateTime(x.created_at)}
                  <span className="block tabular-nums">expected {formatRs(x.expected_cash + x.handed_over)} · counted {formatRs(x.counted_cash)}{x.handed_over > 0 && ` + ${formatRs(x.handed_over)} handed over`} · <b className={tone(x.difference)}>{overShort(x.difference)}</b></span>
                  {x.notes && <span className="block text-slate-500">{x.notes}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {handing && d && <HandoverDialog day={day} left={d.left} names={[...new Set((handovers.data ?? []).map((h) => h.paid_to))]} onClose={() => setHanding(false)} />}
      {cancelling && <CancelDialog handover={cancelling} onClose={() => setCancelling(null)} />}
    </section>
  )
}

function Line({ label, value }: { label: ReactNode; value: string }) {
  return <><dt className="text-slate-600">{label}</dt><dd className="text-right tabular-nums">{value}</dd></>
}

function useRefreshDrawer() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['sales', 'report'] })
}

function CountForm({ day, drawer, onDone, onCancel }: { day: string; drawer: Drawer; onDone: () => void; onCancel?: () => void }) {
  const toast = useToast()
  const refresh = useRefreshDrawer()
  const [counted, setCounted] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const n = counted === '' ? null : Number(counted)
  const diff = n == null ? null : n + drawer.handed_over - drawer.expected

  async function save() {
    if (n == null) return
    setBusy(true)
    const { error } = await supabase.rpc('record_cash_count', { p_day: day, p_tz: userTimeZone, p_counted: n, p_notes: notes })
    if (error) { setBusy(false); return toast(errorMessage(error), 'error') }
    await refresh()
    setBusy(false)
    toast('Cash count saved')
    onDone()
  }
  return (
    <div className="space-y-3">
      {drawer.handed_over > 0 && <p className="text-sm text-slate-600">Count only what is in the drawer now. The {formatRs(drawer.handed_over)} already handed over is added for you.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Counted cash (Rs)"><Input inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ''))} /></Field>
        <div className={cx('grid place-items-center rounded-xl p-2 text-center', diff == null ? 'bg-slate-50 text-slate-400' : diff === 0 ? 'bg-emerald-50 text-emerald-800' : diff > 0 ? 'bg-sky-50 text-sky-800' : 'bg-rose-50 text-rose-800')}>
          <div><div className="text-xs">Difference</div><div className="text-xl font-bold tabular-nums">{diff == null ? '–' : overShort(diff)}</div></div>
        </div>
      </div>
      <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></Field>
      <div className="flex gap-2">
        <Button busy={busy} disabled={n == null} onClick={() => void save()}>Save count</Button>
        {onCancel && <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>}
      </div>
    </div>
  )
}

function HandoverDialog({ day, left, names, onClose }: { day: string; left: number; names: string[]; onClose: () => void }) {
  const toast = useToast()
  const refresh = useRefreshDrawer()
  const [id] = useState(() => crypto.randomUUID()) // same id on a retry, so it is never recorded twice
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const n = Number(amount || 0)

  async function save() {
    setBusy(true); setError(null)
    const { error } = await supabase.rpc('record_cash_handover', { p_id: id, p_day: day, p_tz: userTimeZone, p_amount: n, p_to: to, p_notes: notes })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    toast(`${formatRs(n)} handed over to ${to.trim()}`)
    void refresh()
    onClose()
  }
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Hand over cash · ${formatDayKey(day)}`}
      footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button busy={busy} disabled={n <= 0 || n > left || !to.trim()} onClick={() => void save()}>Record {n > 0 ? formatRs(n) : 'hand-over'}</Button></>}>
      <div className="space-y-3">
        {error && <ErrorBox>{error}</ErrorBox>}
        <Field label="Amount (Rs) *" error={n > left ? `Only ${formatRs(left)} should be in the drawer. If there is more, save a count first.` : null}>
          <Input autoFocus inputMode="numeric" className="text-xl font-bold" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Button size="sm" variant="secondary" onClick={() => setAmount(String(left))}>All: {formatRs(left)}</Button>
        <Field label="Who took it? *"><Input list="handover-names" value={to} maxLength={80} onChange={(e) => setTo(e.target.value)} placeholder="Name" /></Field>
        <datalist id="handover-names">{names.map((x) => <option key={x} value={x} />)}</datalist>
        <Field label="Notes"><Input value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></Field>
        <div className="flex justify-between rounded-xl bg-slate-50 px-4 py-3"><span className="text-slate-600">Left in the drawer after this</span><b className="tabular-nums">{formatRs(Math.max(0, left - n))}</b></div>
      </div>
    </Modal>
  )
}

function CancelDialog({ handover, onClose }: { handover: Handover; onClose: () => void }) {
  const toast = useToast()
  const refresh = useRefreshDrawer()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function go() {
    setBusy(true); setError(null)
    const { error } = await supabase.rpc('cancel_cash_handover', { p_id: handover.id, p_reason: reason })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    toast('Hand-over cancelled')
    void refresh()
    onClose()
  }
  return (
    <Modal open onClose={onClose} size="sm" title="Cancel this hand-over?"
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" busy={busy} disabled={!reason.trim()} onClick={() => void go()}>Cancel hand-over</Button></>}>
      <div className="space-y-3">
        {error && <ErrorBox>{error}</ErrorBox>}
        <p>{formatRs(handover.amount)} to <b>{handover.paid_to}</b> goes back into the drawer in the app. It stays in the list as cancelled.</p>
        <Field label="Why? *"><Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong amount" /></Field>
      </div>
    </Modal>
  )
}
