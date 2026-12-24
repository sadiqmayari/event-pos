import { Banknote, CircleCheck, CloudOff, CreditCard, QrCode } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button, cx, ErrorBox, Input, Modal, Spinner } from '../../components/ui'
import { NumPad } from '../../components/NumPad'
import { formatRs } from '../../lib/money'
import type { Totals } from '../../lib/pricing'
import { isCashless, isPartCash, PAYMENT_LABEL, type PaymentMethod, type Sale } from '../../lib/types'
import type { AppError } from '../../lib/errors'
import { useCart } from './cartStore'
import { buildLocalSale, buildPayload, rememberLastSale, submitSale, type PriceChange, type StockShortage } from './submitSale'
import { enqueueSale, nextTempNo, setNetworkDown, useOutbox } from '../offline/outbox'
import { useAuth } from '../../auth/AuthProvider'
import { printReceipt, usePrinterConfig } from '../receipts/printer'

export type PrintStatus = { state: 'idle' | 'printing' | 'done'; via?: 'direct' | 'browser' | 'station'; station?: string; warning?: string }

export async function runPrint(sale: Sale, reprint: boolean, set: (s: PrintStatus) => void) {
  set({ state: 'printing' })
  try {
    const r = await printReceipt(sale, { reprint })
    set({ state: 'done', via: r.via, station: r.station, warning: r.warning })
  } catch (err) {
    set({ state: 'done', warning: (err as Error).message })
  }
}

type Phase =
  | { kind: 'form' }
  | { kind: 'saving' }
  | { kind: 'done'; sale: Sale }
  | { kind: 'error'; error: AppError; shortages?: StockShortage[]; priceChanges?: PriceChange[] }

type Field = 'received' | 'card'

function quickCash(total: number): number[] {
  const out = new Set<number>([total])
  for (const step of [100, 500, 1000, 5000]) out.add(Math.ceil(total / step) * step)
  return [...out].filter((v) => v > 0).sort((a, b) => a - b).slice(0, 5)
}

export function PaymentDialog({ open, totals, onClose, onFixStock, onFixPrices }: {
  open: boolean
  totals: Totals
  onClose: () => void
  onFixStock: (s: StockShortage[]) => void
  onFixPrices: (c: PriceChange[]) => void
}) {
  const { lines, billDiscount, ensureSaleId, clear } = useCart()
  const { profile, session } = useAuth()
  const [phase, setPhase] = useState<Phase>({ kind: 'form' })
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [received, setReceived] = useState('')
  const [card, setCard] = useState('')
  const [cardRef, setCardRef] = useState('')
  const [field, setField] = useState<Field>('received')
  const [print, setPrint] = useState<PrintStatus>({ state: 'idle' })

  useEffect(() => {
    if (open) { setPhase({ kind: 'form' }); setReceived(''); setCard(''); setCardRef(''); setField('received'); setPrint({ state: 'idle' }) }
  }, [open])

  const total = totals.total
  const cashless = isCashless(method)
  const partCash = isPartCash(method)
  const byQr = method === 'qr' || method === 'qr_cash'
  const partName = byQr ? 'QR' : 'Card'
  const cardN = Number(card || 0) // the card or QR part of a two-part payment
  const cashDue = method === 'cash' ? total : partCash ? Math.max(0, total - cardN) : 0
  const receivedN = received === '' ? cashDue : Number(received)
  const change = Math.max(0, receivedN - cashDue)

  const problem = useMemo(() => {
    if (partCash && (cardN <= 0 || cardN >= total)) return `${partName} part must be between Rs 1 and ${formatRs(Math.max(total - 1, 0))}.`
    if (!cashless && receivedN < cashDue) return `Cash received is less than ${formatRs(cashDue)}.`
    return null
  }, [partCash, partName, cashless, cardN, total, receivedN, cashDue])

  async function complete() {
    if (problem) return
    setPhase({ kind: 'saving' })
    const saleId = ensureSaleId()
    const pay = { method, cashReceived: cashless ? null : receivedN, cardAmount: method === 'split' ? cardN : null, qrAmount: method === 'qr_cash' ? cardN : null, cardRef }
    const finish = (sale: Sale) => {
      rememberLastSale(sale)
      clear() // the sale is safely stored — the cart can go
      setPhase({ kind: 'done', sale })
      if (usePrinterConfig.getState().autoPrint) void runPrint(sale, false, setPrint)
    }

    // 1) online: wait for the database to confirm (shorter wait if the network was already flaky)
    if (navigator.onLine) {
      const res = await submitSale(buildPayload(saleId, lines, billDiscount, pay), useOutbox.getState().networkDown ? 6_000 : 20_000)
      if (res.ok) return finish(res.sale)
      if (res.error.code !== 'NETWORK') {
        return setPhase({ kind: 'error', error: res.error, shortages: res.shortages, priceChanges: res.priceChanges })
      }
    }

    // 2) offline (or the server could not be reached): keep the sale on this device and sync it later.
    //    Same sale id, so if it actually reached the server, syncing will not record it twice.
    try {
      const temp = nextTempNo()
      const payload = buildPayload(saleId, lines, billDiscount, pay, { offline: true, temp_no: temp })
      const preview = buildLocalSale(payload, totals, { id: session?.user.id ?? '', name: profile?.full_name ?? 'Cashier' }, billDiscount?.reasonName)
      enqueueSale({ id: saleId, temp_no: temp, payload, preview })
      setNetworkDown(true)
      finish(preview)
    } catch (err) {
      setPhase({ kind: 'error', error: { code: 'STORAGE', message: 'Could not save the sale on this device: ' + (err as Error).message } })
    }
  }

  const saving = phase.kind === 'saving'
  const close = saving ? () => {} : onClose

  if (phase.kind === 'done') return open ? <DoneView sale={phase.sale} onNext={onClose} print={print}
    onPrint={() => void runPrint(phase.sale, print.state === 'done', setPrint)} /> : null

  return (
    <Modal open={open} onClose={close} title={`Payment · ${formatRs(total)}`} size="xl"
      footer={phase.kind === 'error' ? null : <div className="flex w-full gap-2 sm:w-auto">
        <Button variant="secondary" size="lg" className="px-5" onClick={close} disabled={saving}>Back</Button>
        <Button variant="success" size="lg" className="flex-1 font-extrabold sm:min-w-64" busy={saving} disabled={Boolean(problem)} onClick={() => void complete()}>
          {saving ? 'Saving…' : <>Complete sale<span className="hidden min-[400px]:inline"> · {formatRs(total)}</span></>}
        </Button>
      </div>}>
      {phase.kind === 'error' ? (
        <ErrorView phase={phase} onRetry={() => void complete()} onBack={() => setPhase({ kind: 'form' })}
          onFixStock={(s) => { onFixStock(s); onClose() }}
          onFixPrices={(c) => { onFixPrices(c); onClose() }} />
      ) : (
        <div className={cx('grid gap-3 md:grid-cols-[1fr_320px] md:gap-6', saving && 'pointer-events-none opacity-60')}>
          {/* phones: compact so the keypad and Complete sale fit without scrolling */}
          <div className="space-y-3 md:space-y-4">
            <div className="grid grid-cols-5 gap-1.5 md:gap-2">
              {(['cash', 'card', 'qr', 'split', 'qr_cash'] as PaymentMethod[]).map((m) => (
                <button key={m} type="button" aria-pressed={method === m} onClick={() => { setMethod(m); if (m !== method) { setCardRef(''); setCard(''); setReceived('') } setField(isPartCash(m) ? 'card' : 'received') }}
                  className={cx('flex h-12 items-center justify-center gap-1.5 rounded-2xl border-2 px-1 text-xs leading-tight font-bold transition-colors max-md:flex-col max-md:gap-0.5 md:h-16 md:text-sm',
                    method === m ? 'border-teal-700 bg-teal-700 text-white shadow-md shadow-teal-700/20' : 'border-line bg-white text-slate-700 hover:border-slate-300')}>
                  {m === 'cash' ? <Banknote className="size-5 shrink-0" aria-hidden /> : m === 'card' ? <CreditCard className="size-5 shrink-0" aria-hidden /> : m === 'qr' ? <QrCode className="size-5 shrink-0" aria-hidden /> : null}
                  {PAYMENT_LABEL[m]}
                </button>
              ))}
            </div>

            {!cashless && (
              <>
                {/* phones: boxes side by side; larger screens: stacked */}
                <div className="grid grid-cols-2 gap-2 md:grid-cols-1 md:gap-4">
                  {partCash && <>
                    <AmountBox label={`${partName} amount`} value={card ? formatRs(cardN) : 'Enter'} active={field === 'card'} onClick={() => setField('card')} />
                    <div className="hidden md:block"><Row label="Cash part" value={formatRs(cashDue)} /></div>
                  </>}
                  <AmountBox label="Cash received" value={received === '' ? formatRs(cashDue) : formatRs(receivedN)}
                    hint={received === '' ? 'exact' : undefined} active={field === 'received'} onClick={() => setField('received')} />
                  <div className={cx('rounded-2xl px-3 py-2 md:order-last md:block md:p-4 md:text-center',
                    'flex flex-col justify-center',
                    change > 0 ? 'bg-amber-50 ring-1 ring-amber-200' : 'bg-slate-50 ring-1 ring-line')}>
                    <div className="text-xs font-semibold text-slate-600 md:text-sm">
                      Change to give
                    </div>
                    <div className="text-2xl font-extrabold tracking-tight whitespace-nowrap tabular-nums max-[380px]:text-xl md:text-4xl">{formatRs(change)}</div>
                  </div>
                  {/* phones, two-part payment: reference sits beside the change box */}
                  {partCash && (
                    <Input value={cardRef} maxLength={30} onChange={(e) => setCardRef(e.target.value)} aria-label={byQr ? 'QR payment reference (optional)' : 'Card last 4 digits or reference (optional)'}
                      placeholder={byQr ? 'QR ref' : 'Card last 4 / ref'} className="h-full md:hidden" />
                  )}
                  <div className={cx('no-scrollbar col-span-2 -mx-1 flex gap-2 overflow-x-auto px-1 md:col-span-1 md:mx-0 md:flex-wrap md:overflow-visible md:px-0',
                    partCash && 'max-md:hidden')}>
                    {quickCash(cashDue).map((v) => (
                      <button key={v} type="button" onClick={() => { setReceived(String(v)); setField('received') }}
                        className="h-10 shrink-0 rounded-full border border-line bg-white px-4 font-bold tabular-nums shadow-xs active:bg-slate-100 md:h-12 md:min-w-24">
                        {v === cashDue ? 'Exact' : formatRs(v)}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            {method !== 'cash' && (
              <label className={cx('block', partCash && 'max-md:hidden')}>
                <span className="mb-1 block text-sm font-medium text-slate-700 max-md:sr-only">{byQr ? 'QR payment reference (optional)' : 'Card last 4 digits or reference (optional)'}</span>
                <Input value={cardRef} maxLength={30} onChange={(e) => setCardRef(e.target.value)} placeholder={byQr ? 'QR payment ref (optional)' : 'Card last 4 digits / ref (optional)'} />
                <span className={cx('mt-1 block text-xs text-slate-500', partCash && 'max-md:hidden')}>
                  {byQr
                    ? <>Customer scans your QR and pays {formatRs(partCash ? cardN : total)}. Check that the money has arrived, then complete the sale here.</>
                    : <>Charge {formatRs(partCash ? cardN : total)} on the bank card machine first, then complete the sale here.</>}
                </span>
              </label>
            )}
            {problem && (received !== '' || (partCash && card !== '')) && <p className="text-sm text-rose-600 md:text-base">{problem}</p>}
          </div>

          {!cashless ? (
            <NumPad value={field === 'card' ? card : received} onChange={field === 'card' ? setCard : setReceived} />
          ) : (
            <div className="hidden rounded-2xl bg-slate-50 p-6 text-center text-slate-500 md:block">
              {method === 'qr' ? <QrCode className="mx-auto size-12 text-slate-400" aria-hidden /> : <CreditCard className="mx-auto size-12 text-slate-400" aria-hidden />}
              <p className="mt-2">{PAYMENT_LABEL[method]} amount</p>
              <p className="text-3xl font-bold text-slate-800">{formatRs(total)}</p>
            </div>
          )}
        </div>
      )}
      {saving && (
        <div className="mt-4 flex items-center justify-center gap-2 text-teal-800"><Spinner /> Saving sale — please wait, do not close…</div>
      )}
    </Modal>
  )
}

function AmountBox({ label, value, hint, active, onClick }: { label: string; value: string; hint?: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className={cx('flex w-full flex-col items-start rounded-2xl border-2 bg-white px-3 py-2 text-left md:flex-row md:items-center md:justify-between md:px-4 md:py-3',
        active ? 'border-teal-600 ring-4 ring-teal-600/15' : 'border-slate-200')}>
      <span className="text-xs font-medium text-slate-600 md:text-sm">{label}{hint && <span className="hidden text-slate-400 min-[400px]:inline"> · {hint}</span>}</span>
      <span className="text-2xl font-bold whitespace-nowrap tabular-nums max-[380px]:text-xl">{value}</span>
    </button>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between px-1 text-slate-600"><span>{label}</span><span className="font-semibold">{value}</span></div>
}

function ErrorView({ phase, onRetry, onBack, onFixStock, onFixPrices }: {
  phase: Extract<Phase, { kind: 'error' }>
  onRetry: () => void
  onBack: () => void
  onFixStock: (s: StockShortage[]) => void
  onFixPrices: (c: PriceChange[]) => void
}) {
  const { error, shortages, priceChanges } = phase
  const network = error.code === 'NETWORK'
  return (
    <div className="space-y-4">
      <ErrorBox>
        <p className="text-lg font-bold">{network ? 'Sale NOT confirmed' : 'Sale not saved'}</p>
        <p>{error.message}</p>
        {network && <p className="mt-1 text-sm">Do not hand over goods yet. Press “Try again” — if the sale actually went through, it will not be recorded twice.</p>}
      </ErrorBox>
      {shortages && shortages.length > 0 && (
        <ul className="divide-y rounded-xl border border-slate-200">
          {shortages.map((s) => (
            <li key={s.product_id} className="flex justify-between px-4 py-2">
              <span className="font-medium">{s.name}</span>
              <span>wanted {s.requested}, <b className="text-rose-700">only {s.available} left</b></span>
            </li>
          ))}
        </ul>
      )}
      {priceChanges && priceChanges.length > 0 && (
        <ul className="divide-y rounded-xl border border-slate-200">
          {priceChanges.map((c) => (
            <li key={c.bundle_id ?? c.product_id} className="flex justify-between px-4 py-2">
              <span className="font-medium">{c.name}</span>
              <span>{formatRs(c.old_price)} → <b>{formatRs(c.new_price)}</b></span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="lg" onClick={onBack}>Back to payment</Button>
        {shortages && <Button size="lg" onClick={() => onFixStock(shortages)}>Fix cart to available stock</Button>}
        {priceChanges && <Button size="lg" onClick={() => onFixPrices(priceChanges)}>Use new prices</Button>}
        {network && <Button size="lg" onClick={onRetry}>Try again</Button>}
      </div>
    </div>
  )
}

function DoneView({ sale, onNext, print, onPrint }: { sale: Sale; onNext: () => void; print: PrintStatus; onPrint: () => void }) {
  return (
    <Modal open onClose={onNext} title="Sale complete" size="md"
      footer={<div className="flex w-full gap-2">
        <Button variant="secondary" size="lg" className="flex-1" busy={print.state === 'printing'} onClick={onPrint}>
          {print.state === 'done' ? 'Reprint' : 'Print receipt'}
        </Button>
        <Button variant="success" size="lg" className="flex-[2]" autoFocus onClick={onNext}>New sale</Button>
      </div>}>
      {/* Compact so it fits a phone screen without scrolling: invoice line, then the one number that matters. */}
      <div className="space-y-3">
        {sale.invoice_no ? (
          <div className="flex items-center gap-3">
            <div className="grid size-11 shrink-0 place-items-center rounded-full bg-emerald-50 ring-4 ring-emerald-50/60"><CircleCheck className="size-7 text-emerald-600" aria-hidden /></div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-500">Saved · Invoice</div>
              <div className="text-2xl leading-tight font-extrabold tracking-tight">#{sale.invoice_no}</div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 rounded-2xl bg-amber-50 px-3 py-2 text-amber-900">
            <CloudOff className="size-7 shrink-0" aria-hidden />
            <div className="min-w-0 text-sm">
              <div className="font-bold">Saved on this device (offline) · <span className="font-black">{sale.temp_no}</span></div>
              <div>Gets its invoice number when the connection returns.</div>
            </div>
          </div>
        )}
        {!isCashless(sale.payment_method) ? (
          <div className="rounded-2xl bg-amber-50 px-4 py-3 text-center ring-1 ring-amber-200">
            <div className="text-sm font-semibold text-amber-900">Give change</div>
            <div className="text-5xl font-extrabold tracking-tight tabular-nums">{formatRs(sale.change_due)}</div>
            <div className="mt-1 text-sm font-medium text-amber-900/80 tabular-nums">
              Total {formatRs(sale.total)}
              {sale.cash_received != null && <> · Cash {formatRs(sale.cash_received)}</>}
              {sale.card_amount > 0 && <> · Card {formatRs(sale.card_amount)}</>}
              {(sale.qr_amount ?? 0) > 0 && <> · QR {formatRs(sale.qr_amount ?? 0)}</>}
            </div>
          </div>
        ) : (
          <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-center ring-1 ring-emerald-200">
            <div className="text-sm font-semibold text-emerald-900">{sale.payment_method === 'qr' ? 'Paid by QR' : 'Paid by card'}</div>
            <div className="text-5xl font-extrabold tracking-tight tabular-nums">{formatRs(sale.total)}</div>
            <div className="mt-1 text-sm font-medium text-emerald-900/80">No change to give</div>
          </div>
        )}
        {print.state === 'printing' && <p className="text-center text-sm text-slate-500">Printing receipt…</p>}
        {print.state === 'done' && !print.warning && <p className="text-center text-sm text-emerald-700">{print.via === 'station' ? `Printed at ${print.station}.` : print.via === 'direct' ? 'Receipt sent to printer.' : 'Receipt sent to browser printing.'}</p>}
        {print.warning && <p className="text-center text-sm text-amber-700">{print.warning}</p>}
      </div>
    </Modal>
  )
}
