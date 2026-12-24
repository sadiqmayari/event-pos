import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { Badge, Button, ErrorBox, Field, Input, Modal, Select, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { formatDate, formatDateTime, localDateKey } from '../../lib/time'
import type { EventRow } from '../../lib/types'
import { downloadFullBackup } from '../reports/exports'
import { ClosingStockDialog } from './ClosingStockDialog'
import { EVENTS_KEY, useCurrentEvent, useEvents, useViewedEvent } from './useEvents'

const num = (v: unknown) => Number(v ?? 0)

export function EventsPage() {
  const { event: current, isLoading } = useCurrentEvent()
  const all = useEvents()
  const past = (all.data ?? []).filter((e) => e.status === 'closed')

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-3 sm:p-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">Events</h1>
        <p className="text-slate-600">Each event keeps its own products, stock, sales, invoice numbers and cash. Only one event can be open; close it before starting the next.</p>
      </div>
      {isLoading ? <Spinner /> : current ? <CurrentEvent event={current} /> : <StartEvent pastEvents={past} />}
      <section className="space-y-2">
        <h2 className="text-lg font-bold">Past events</h2>
        {past.length === 0 ? <p className="text-slate-500">No closed events yet.</p> : (
          <ul className="divide-y divide-slate-100 rounded-2xl border border-line bg-white shadow-card">
            {past.map((e) => <PastEventRow key={e.id} event={e} />)}
          </ul>
        )}
      </section>
    </div>
  )
}

function CurrentEvent({ event }: { event: EventRow }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [name, setName] = useState(event.name)
  const [start, setStart] = useState(event.start_date ?? '')
  const [days, setDays] = useState(String(event.days))
  const [float, setFloat] = useState(String(event.opening_float))
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)

  useEffect(() => {
    setName(event.name); setStart(event.start_date ?? ''); setDays(String(event.days)); setFloat(String(event.opening_float))
  }, [event])

  async function save() {
    const d = Number(days)
    if (!Number.isInteger(d) || d < 1 || d > 31) return toast('Days must be between 1 and 31', 'error')
    setBusy(true)
    const { error } = await supabase.rpc('update_event', {
      p_id: event.id, p_name: name, p_start_date: start || null, p_days: d, p_opening_float: Number(float || 0),
    })
    setBusy(false)
    if (error) return toast(errorMessage(error), 'error')
    toast('Event saved')
    void qc.invalidateQueries({ queryKey: EVENTS_KEY })
  }

  return (
    <section className="space-y-4 rounded-2xl border-2 border-teal-600 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-xl font-bold">{event.name}</h2>
        <Badge tone="green">Open</Badge>
        <span className="text-sm text-slate-500">opened {formatDateTime(event.opened_at)}{event.opened_by_name ? ` by ${event.opened_by_name}` : ''} · {event.last_invoice_no} invoices so far</span>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Event name (top of receipts)"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="First day"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Number of days"><Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Opening cash on day 1 (Rs)"><Input inputMode="numeric" value={float} onChange={(e) => setFloat(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button busy={busy} onClick={() => void save()}>Save event</Button>
        <Button variant="danger" className="ml-auto" onClick={() => setClosing(true)}>Close event…</Button>
      </div>
      {closing && <CloseEventDialog event={event} onClose={() => setClosing(false)} />}
    </section>
  )
}

function CloseEventDialog({ event, onClose }: { event: EventRow; onClose: () => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [backedUp, setBackedUp] = useState(false)
  const [counting, setCounting] = useState(false)
  const navigate = useNavigate()
  const [confirmText, setConfirmText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const checks = useQuery({
    queryKey: ['event-checks', event.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('close_event_checks', { p_id: event.id })
      if (error) throw error
      return data as { cash_outstanding: { cashier: string; outstanding: number }[]; print_jobs_pending: number; invoices: number; total: number; stock_units_left?: number; stock_units_oversold?: number }
    },
  })

  async function backup() {
    try { await downloadFullBackup({ event: event.name }); setBackedUp(true) } catch (err) { setError(errorMessage(err)) }
  }

  async function close() {
    setBusy(true); setError(null)
    const { error } = await supabase.rpc('close_event', { p_id: event.id })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    toast(`“${event.name}” is closed`)
    void qc.invalidateQueries({ queryKey: EVENTS_KEY })
    onClose()
  }

  const c = checks.data
  const stockKnown = c?.stock_units_left !== undefined && c?.stock_units_left !== null
  const stockLeft = num(c?.stock_units_left ?? 0)
  const oversold = num(c?.stock_units_oversold ?? 0)
  if (counting) return <ClosingStockDialog event={event} onClose={() => setCounting(false)} onDone={() => { setCounting(false); void checks.refetch() }} />
  return (
    <Modal open onClose={onClose} title={`Close “${event.name}”`} size="lg"
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="danger" busy={busy} disabled={confirmText.trim().toUpperCase() !== 'CLOSE' || !c || !stockKnown || stockLeft > 0 || oversold > 0} onClick={() => void close()}>Close event for good</Button>
      </>}>
      <div className="space-y-4">
        <p>After closing, nobody can sell, void, change stock or record cash in this event. Its reports and history stay available. Make sure every till has synced <b>before</b> the closing stock count: an offline sale that arrives after the count is refused, because the stock is already 0.</p>
        {checks.isLoading ? <Spinner /> : checks.error ? <ErrorBox>{errorMessage(checks.error)}</ErrorBox> : c && (
          <ul className="space-y-2">
            <li className="rounded-xl bg-slate-50 px-4 py-2">{num(c.invoices)} invoices · {formatRs(num(c.total))} sales</li>
            <li className={`rounded-xl px-4 py-2 ${c.cash_outstanding.length ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'}`}>
              {c.cash_outstanding.length
                ? <>Cash still to collect: {c.cash_outstanding.map((x) => `${x.cashier} ${formatRs(num(x.outstanding))}`).join(' · ')} ({event.cash_by_invoice ? 'mark it on the Collect cash screen; floats in Reports → Cash by cashier' : 'Reports → Cash by cashier'})</>
                : 'All cash collected from cashiers ✓'}
            </li>
            <li className={`rounded-xl px-4 py-2 ${num(c.print_jobs_pending) ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'}`}>
              {num(c.print_jobs_pending) ? `${c.print_jobs_pending} receipt(s) still waiting at the print station` : 'No receipts waiting to print ✓'}
            </li>
            <li className={`flex flex-wrap items-center gap-2 rounded-xl px-4 py-2 ${!stockKnown || stockLeft || oversold ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'}`}>
              {!stockKnown
                ? <span>Closing stock count needs a database update (migration 017) before this event can close.</span>
                : stockLeft || oversold
                ? <><span className="mr-auto">Closing stock count: <b>{stockLeft}</b> units still in stock{oversold > 0 && <>, <b>{oversold}</b> sold without stock</>}. Count trials, damaged, gifts and missing; the rest is returned.</span>
                    <Button size="sm" onClick={() => setCounting(true)}>Do closing stock count</Button></>
                : <><span className="mr-auto">Stock closed ✓ all stock is 0</span>
                    <Button size="sm" variant="secondary" onClick={() => { onClose(); navigate('/reports') }}>View report</Button></>}
            </li>
            <li className="rounded-xl bg-amber-50 px-4 py-2 text-amber-900">Make sure every till is online and shows no “to sync” badge, so offline sales are in.</li>
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={() => void backup()}>Download final backup</Button>
          {backedUp && <span className="text-emerald-700">Backup downloaded ✓</span>}
        </div>
        <Field label='Type CLOSE to confirm'><Input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} /></Field>
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    </Modal>
  )
}

function StartEvent({ pastEvents }: { pastEvents: EventRow[] }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [start, setStart] = useState(localDateKey())
  const [days, setDays] = useState('4')
  const [float, setFloat] = useState('0')
  const [copyFrom, setCopyFrom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function open() {
    setError(null)
    const d = Number(days)
    if (!name.trim()) return setError('Give the event a name.')
    if (!Number.isInteger(d) || d < 1 || d > 31) return setError('Days must be between 1 and 31.')
    setBusy(true)
    const { error } = await supabase.rpc('open_event', {
      p_name: name, p_start_date: start || null, p_days: d, p_opening_float: Number(float || 0), p_copy_catalog_from: copyFrom || null,
    })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    toast(`“${name.trim()}” is open`)
    void qc.invalidateQueries({ queryKey: EVENTS_KEY })
  }

  return (
    <section className="space-y-4 rounded-2xl border border-line bg-white shadow-card p-4 sm:p-5">
      <div className="flex items-center gap-2"><h2 className="mr-auto text-xl font-bold">Start a new event</h2><Badge tone="amber">No event open — selling is off</Badge></div>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Event name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Spring Fair 2027" /></Field>
        <Field label="First day"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Number of days"><Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Opening cash on day 1 (Rs)"><Input inputMode="numeric" value={float} onChange={(e) => setFloat(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
      <Field label="Products" hint="Copying brings names, SKUs, categories and prices only. Stock starts at 0 — add it on the Stock page or by CSV import. Nothing else is copied.">
        <Select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
          <option value="">Start with an empty product list</option>
          {pastEvents.map((e) => <option key={e.id} value={e.id}>Copy the product list of “{e.name}”</option>)}
        </Select>
      </Field>
      <Button busy={busy} onClick={() => void open()}>Open event</Button>
    </section>
  )
}

function PastEventRow({ event }: { event: EventRow }) {
  const nav = useNavigate()
  const view = useViewedEvent((s) => s.set)
  const s = (event.close_summary ?? {}) as Record<string, unknown>
  const go = (to: string) => { view(event.id); void nav(to) }
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="mr-auto">
        <div className="font-semibold">{event.name}</div>
        <div className="text-sm text-slate-500">
          {event.start_date ? formatDate(event.start_date) : 'no start date'} · {event.days} days · closed {event.closed_at ? formatDateTime(event.closed_at) : ''}{event.closed_by_name ? ` by ${event.closed_by_name}` : ''}
        </div>
      </div>
      <span className="text-sm tabular-nums">{num(s.invoices)} invoices · <b>{formatRs(num(s.total) - num(s.returned_total))}</b>{num(s.returns) > 0 && ` after ${num(s.returns)} return${num(s.returns) === 1 ? '' : 's'}`}</span>
      <Button size="sm" variant="secondary" onClick={() => go('/reports')}>Reports</Button>
      <Button size="sm" variant="ghost" onClick={() => go('/history')}>History</Button>
    </li>
  )
}
