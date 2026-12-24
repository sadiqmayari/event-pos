import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Badge, Button, cx, EmptyState, ErrorBox, Input, Modal, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { formatRs } from '../../lib/money'
import { isPartCash } from '../../lib/types'
import { errorMessage } from '../../lib/errors'
import { formatDateTime } from '../../lib/time'
import { useCanCollect } from '../discounts/useDiscountReasons'
import { markCashReceived, unmarkCashReceived, useHandoverBoard, useRefreshHandover, type PendingInvoice, type ReceivedInvoice } from './useHandover'
import { AdjustInvoiceDialog } from './AdjustInvoiceDialog'

const LATE_MIN = 30

function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t) }, [ms])
  return now
}
const ago = (iso: string, now: number) => {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** The main-table desk: cashiers hand in cash; each invoice's cash is marked received here. */
export function CollectPage() {
  const canCollect = useCanCollect()
  const toast = useToast()
  const refresh = useRefreshHandover()
  const { data, isLoading, error } = useHandoverBoard()
  const now = useNow()
  const [tab, setTab] = useState<'pending' | 'received'>('pending')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [find, setFind] = useState('')
  const [busy, setBusy] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [undo, setUndo] = useState<ReceivedInvoice | null>(null)
  const [justDone, setJustDone] = useState<string[]>([])

  const pending = useMemo(() => data?.pending ?? [], [data])
  // drop selections that are no longer waiting
  useEffect(() => {
    setSel((s) => { const ids = new Set(pending.map((p) => p.id)); const n = new Set([...s].filter((x) => ids.has(x))); return n.size === s.size ? s : n })
  }, [pending])

  const groups = useMemo(() => {
    const m = new Map<string, { id: string; name: string; items: PendingInvoice[] }>()
    for (const p of pending) {
      if (!m.has(p.cashier_id)) m.set(p.cashier_id, { id: p.cashier_id, name: p.cashier_name, items: [] })
      m.get(p.cashier_id)!.items.push(p)
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [pending])

  const received = data?.received ?? []
  const todayKey = new Date().toDateString()
  const receivedToday = received.filter((r) => new Date(r.received_at).toDateString() === todayKey)
  const selected = pending.filter((p) => sel.has(p.id))
  const selTotal = selected.reduce((t, p) => t + p.cash_amount, 0)
  const pendingTotal = pending.reduce((t, p) => t + p.cash_amount, 0)

  if (!canCollect) return <div className="p-6"><ErrorBox>Only staff allowed to collect payments can open this page. Ask an admin.</ErrorBox></div>

  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  function onFind(e: FormEvent) {
    e.preventDefault()
    const no = Number(find.replace(/\D/g, ''))
    const hit = pending.find((p) => p.invoice_no === no)
    if (!hit) {
      const done = received.find((r) => r.invoice_no === no)
      toast(done ? `#${no} was already received at ${timeOf(done.received_at)} by ${done.received_by_name ?? 'the desk'}` : `#${no} is not waiting for cash (card, QR, voided or unknown)`, 'info')
      return
    }
    setSel((s) => new Set(s).add(hit.id))
    setFind('')
    document.getElementById(`chip-${hit.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  async function markSelected() {
    if (!selected.length) return
    setBusy(true)
    try {
      const r = await markCashReceived(selected.map((p) => p.id))
      setJustDone(selected.map((p) => p.id))
      setSel(new Set())
      toast(`Received ${formatRs(r.amount)} · ${r.count} invoice${r.count === 1 ? '' : 's'}`)
      await refresh()
    } catch (e) {
      toast(errorMessage(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-extrabold tracking-tight">Collect cash</h1>
        <div className="flex rounded-xl border border-line bg-slate-100 p-1">
          {(['pending', 'received'] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={cx('h-10 rounded-lg px-4 text-sm font-semibold', tab === t ? 'bg-white text-ink shadow-card' : 'text-muted')}>
              {t === 'pending' ? `Waiting · ${pending.length}` : `Received today · ${receivedToday.length}`}
            </button>
          ))}
        </div>
        <form onSubmit={onFind} className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
          <label htmlFor="find-inv" className="hidden text-sm text-slate-600 sm:inline">Invoice #</label>
          <Input id="find-inv" inputMode="numeric" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Type number" className="w-full text-lg font-bold sm:w-40" />
          <Button type="submit" variant="secondary">Find</Button>
        </form>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-right">
          <div className="text-xs text-slate-500">Still with cashiers</div>
          <div className="text-xl font-extrabold text-amber-700 tabular-nums">{formatRs(pendingTotal)}</div>
        </div>
      </div>

      {error && <ErrorBox>Could not load: {errorMessage(error)}</ErrorBox>}
      {isLoading && <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>}

      {tab === 'pending' && data && (
        <>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-slate-600">
            <span className="flex items-center gap-1.5"><span className="size-3.5 rounded border-2 border-amber-500 bg-amber-100" />Waiting</span>
            <span className="flex items-center gap-1.5"><span className="size-3.5 rounded border-2 border-red-600 bg-red-100" />Waiting over {LATE_MIN} min</span>
            <span className="flex items-center gap-1.5"><span className="size-3.5 rounded bg-teal-700" />Selected</span>
            <span className="sm:ml-auto">Tap ✎ on an invoice to add or change a discount. Card-only and QR invoices never wait here.</span>
          </div>
          {groups.length === 0 ? (
            <EmptyState title="All cash is in">No invoice is waiting for its cash right now.</EmptyState>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {groups.map((g) => {
                const total = g.items.reduce((t, p) => t + p.cash_amount, 0)
                return (
                  <section key={g.id} className="rounded-2xl border border-line bg-white shadow-card p-4">
                    <div className="mb-3 flex items-center gap-3">
                      <div className="grid size-10 place-items-center rounded-full bg-teal-100 font-extrabold text-teal-800">{g.name.charAt(0).toUpperCase()}</div>
                      <div>
                        <h2 className="text-lg font-bold">{g.name}</h2>
                        <div className="text-sm text-slate-600"><b className="text-amber-700">{formatRs(total)}</b> to hand in · {g.items.length} invoice{g.items.length === 1 ? '' : 's'}</div>
                      </div>
                      <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setSel((s) => { const n = new Set(s); g.items.forEach((p) => n.add(p.id)); return n })}>Select all</Button>
                    </div>
                    <div className="flex flex-wrap gap-2.5">
                      {g.items.map((p) => {
                        const on = sel.has(p.id)
                        const mins = (now - new Date(p.created_at).getTime()) / 60000
                        const late = mins > LATE_MIN
                        return (
                          <div key={p.id} id={`chip-${p.id}`}
                            className={cx('flex items-stretch overflow-hidden rounded-2xl border-2',
                              on ? 'border-teal-700 bg-teal-700 text-white' : late ? 'chip-late border-red-600 bg-red-50 text-red-950' : 'chip-pending border-amber-500 bg-amber-50 text-amber-950')}>
                            <button type="button" onClick={() => toggle(p.id)} aria-pressed={on} className="min-h-16 min-w-32 px-3 py-2 text-left">
                              <div className="flex items-baseline gap-2">
                                <span className="text-base font-extrabold">#{p.invoice_no}</span>
                                <span className="font-bold tabular-nums">{formatRs(p.cash_amount)}</span>
                                {on && <span aria-hidden>✓</span>}
                              </div>
                              <div className={cx('text-xs', on ? 'text-teal-50' : 'opacity-80')}>
                                {isPartCash(p.payment_method) ? `cash part of ${formatRs(p.total)} · ` : ''}
                                {p.bundle ? `${p.bundle} · ` : ''}
                                {ago(p.created_at, now)} ago
                                {p.adjusted && ' · edited'}
                              </div>
                            </button>
                            <button type="button" onClick={() => setEditId(p.id)} aria-label={`Edit discounts on invoice ${p.invoice_no}`}
                              className={cx('border-l px-3 text-lg', on ? 'border-teal-600 hover:bg-teal-800' : 'border-current/20 hover:bg-black/5')}>✎</button>
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )
              })}
            </div>
          )}
        </>
      )}

      {tab === 'received' && data && (
        <div className="space-y-3">
          {data.voided_after.map((v) => (
            <div key={v.id} className="rounded-2xl border border-orange-300 bg-orange-50 px-4 py-3 text-sm text-orange-900">
              <b>Voided after hand-over:</b> #{v.invoice_no} ({v.cashier_name}) was voided after its cash ({formatRs(v.cash_amount)}) was received at {timeOf(v.received_at)}.
              {' '}Give that money back to the customer from the desk.{v.void_reason ? ` Reason: ${v.void_reason}` : ''}
            </div>
          ))}
          <ReceivedSummary rows={receivedToday} />
          {receivedToday.length === 0 ? <EmptyState title="Nothing received yet today" /> : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-white shadow-card">
              <table className="w-full min-w-[720px]">
                <thead className="bg-slate-50 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase">
                  <tr><th className="px-4 py-3">Invoice</th><th className="px-4 py-3">Cashier</th><th className="px-4 py-3">Sold</th><th className="px-4 py-3">Received</th><th className="px-4 py-3">By</th><th className="px-4 py-3 text-right">Cash</th><th className="px-4 py-3" /></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receivedToday.map((r) => (
                    <tr key={r.id} className={cx(justDone.includes(r.id) && 'bg-emerald-50')}>
                      <td className="px-4 py-2 font-bold">#{r.invoice_no} {r.adjusted && <Badge tone="teal">edited</Badge>}</td>
                      <td className="px-4 py-2">{r.cashier_name}</td>
                      <td className="px-4 py-2 text-sm text-slate-600">{formatDateTime(r.created_at)}</td>
                      <td className="px-4 py-2 text-sm">{timeOf(r.received_at)}</td>
                      <td className="px-4 py-2 text-sm">{r.received_by_name}</td>
                      <td className="px-4 py-2 text-right font-bold tabular-nums">{formatRs(r.cash_amount)}</td>
                      <td className="px-4 py-2 text-right"><Button size="sm" variant="secondary" onClick={() => setUndo(r)}>Undo…</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'pending' && selected.length > 0 && (
        <div className="animate-sheet-up sticky bottom-3 z-30 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-pop sm:px-6">
          <div className="text-lg"><b>{selected.length}</b> selected</div>
          <div className="text-2xl font-extrabold tabular-nums">{formatRs(selTotal)}</div>
          <Button variant="ghost" className="ml-auto text-white hover:bg-slate-800" onClick={() => setSel(new Set())}>Clear</Button>
          <Button variant="success" size="lg" className="w-full sm:w-auto" busy={busy} onClick={() => void markSelected()}>✓ Mark cash received</Button>
        </div>
      )}

      <AdjustInvoiceDialog saleId={editId} onClose={() => setEditId(null)} onDone={() => void refresh()} />
      <UndoDialog row={undo} onClose={() => setUndo(null)} onDone={() => void refresh()} />
    </div>
  )
}

function ReceivedSummary({ rows }: { rows: ReceivedInvoice[] }) {
  const by = new Map<string, { name: string; total: number; n: number }>()
  for (const r of rows) {
    const x = by.get(r.cashier_id) ?? { name: r.cashier_name, total: 0, n: 0 }
    x.total += r.cash_amount; x.n += 1; by.set(r.cashier_id, x)
  }
  if (!by.size) return null
  const all = rows.reduce((t, r) => t + r.cash_amount, 0)
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
        <div className="text-sm text-emerald-800">Received today</div>
        <div className="text-xl font-extrabold tabular-nums text-emerald-900">{formatRs(all)}</div>
      </div>
      {[...by.values()].map((x) => (
        <div key={x.name} className="rounded-2xl border border-line bg-white shadow-card p-3">
          <div className="text-sm text-slate-600">{x.name} · {x.n}</div>
          <div className="text-xl font-bold tabular-nums">{formatRs(x.total)}</div>
        </div>
      ))}
    </div>
  )
}

function UndoDialog({ row, onClose, onDone }: { row: ReceivedInvoice | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { setReason(''); setErr(null) }, [row])
  async function go() {
    if (!row) return
    setBusy(true); setErr(null)
    try {
      await unmarkCashReceived(row.id, reason)
      toast(`#${row.invoice_no} is waiting again`, 'info')
      onDone(); onClose()
    } catch (e) { setErr(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Modal open={Boolean(row)} onClose={onClose} size="sm" title={row ? `Undo #${row.invoice_no}?` : 'Undo'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" busy={busy} disabled={reason.trim().length < 2} onClick={() => void go()}>Undo receipt</Button></>}>
      <div className="space-y-3">
        {err && <ErrorBox>{err}</ErrorBox>}
        <p className="text-slate-600">The cash for this invoice goes back to "waiting". Give the money back to {row?.cashier_name} if you took it by mistake.</p>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Why? (required)</span>
          <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. marked the wrong invoice" />
        </label>
      </div>
    </Modal>
  )
}
