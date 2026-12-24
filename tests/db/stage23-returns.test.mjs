import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER, CASHIER2 } from './harness.mjs'

const db = await setup()
const rpc = async (who, sql, params) => (await as(db, who, sql, params)).rows[0].s
const sell = (extra, who = CASHIER) => rpc(who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), payment_method: 'cash', ...extra })])
const ret = (sale, items, extra = {}, who = ADMIN) => rpc(who, `select public.create_return($1::jsonb) as s`,
  [JSON.stringify({ id: crypto.randomUUID(), sale_id: sale.id, refund_method: 'cash', reason: 'did not like it', items, ...extra })])
const itemsOf = async (id) => (await db.query(`select * from public.sale_items where sale_id = $1 order by id`, [id])).rows
const stock = async (id) => (await db.query(`select stock_qty from public.products where id = $1`, [id])).rows[0].stock_qty
const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const [A, B, C] = (await db.query(`select id, price::int from public.products where event_id = $1 and stock_qty > 20 and price > 150 order by name limit 3`, [E])).rows
const ledgerOk = async () => (await db.query(`select count(*)::int n from public.products p where event_id = $1 and stock_qty <> (select coalesce(sum(delta),0) from public.stock_movements m where m.product_id = p.id)`, [E])).rows[0].n
const drift = await ledgerOk()
const gaps = async () => new Map((await as(db, ADMIN, `select * from public.closing_stock_report($1)`, [E])).rows.map((r) => [r.product_id, r.received - r.sold - r.trial - r.damaged - r.gift - r.missing - r.returned - r.left_now]))
const gapsBefore = await gaps() // sample products start without stock history, so compare with the start
const cashDue = async () => Number((await as(db, ADMIN, `select * from public.cashier_summary((now() at time zone 'UTC')::date, 'UTC')`)).rows.find((r) => r.cashier_id === CASHIER).outstanding)

console.log('a simple return')
const s1 = await sell({ items: [{ product_id: A.id, qty: 3 }, { product_id: B.id, qty: 1 }] })
const [a1, b1] = await itemsOf(s1.id)
const stockA = await stock(A.id), due = await cashDue()
for (const [n, who, re] of [['cashier', CASHIER, /NOT_AUTHORIZED/], ['logged-out user', null, /permission denied/]])
  await expectErr(`${n} cannot create a return`, re, () => ret(s1, [{ sale_item_id: a1.id, qty: 1 }], {}, who))
const id1 = crypto.randomUUID()
const r1 = await expectOk('admin returns 1 of 3', () => ret(s1, [{ sale_item_id: a1.id, qty: 1 }], { id: id1, expected_total: A.price }))
check('R-1, linked to the invoice, full unit price back', r1.return_no === 1 && r1.sale_id === s1.id && r1.invoice_no === s1.invoice_no && r1.total === A.price && r1.items.length === 1 && r1.items[0].amount === A.price)
check('stock is back', (await stock(A.id)) === stockA + 1)
const again = await ret(s1, [{ sale_item_id: a1.id, qty: 1 }], { id: id1 })
check('double tap does not refund twice', again.return_no === 1 && (await stock(A.id)) === stockA + 1)
const after = (await db.query(`select * from public.sales where id = $1`, [s1.id])).rows[0]
check('invoice total and payment unchanged, marker set', Number(after.total) === s1.total && Number(after.cash_amount) === s1.cash_amount && after.returns_count === 1 && Number(after.returned_total) === A.price)
check('cashier still hands in the full cash', (await cashDue()) === due)
await expectErr('cannot return more than is left', /TOO_MANY: only 2/, () => ret(s1, [{ sale_item_id: a1.id, qty: 3 }]))
await expectErr('nor by listing it twice', /TOO_MANY/, () => ret(s1, [{ sale_item_id: a1.id, qty: 2 }, { sale_item_id: a1.id, qty: 1, damaged: true }]))
await expectErr('stale refund amount is refused', /REFUND_CHANGED/, () => ret(s1, [{ sale_item_id: a1.id, qty: 1 }], { expected_total: 1 }))
check('refused returns leave no trace', (await stock(A.id)) === stockA + 1 && (await db.query(`select last_return_no::int n from public.events where id = $1`, [E])).rows[0].n === 1)

console.log('damaged, checks and locks')
const r2 = await ret(s1, [{ sale_item_id: a1.id, qty: 1, damaged: true }], { refund_method: 'bank', refund_ref: 'IBFT-7' })
check('damaged: refunded, not back in stock', r2.return_no === 2 && r2.total === A.price && (await stock(A.id)) === stockA + 1 && r2.refund_ref === 'IBFT-7')
const s2 = await sell({ items: [{ product_id: A.id, qty: 1 }] })
const [a2] = await itemsOf(s2.id)
await expectErr('item of another invoice refused', /not part of invoice/, () => ret(s1, [{ sale_item_id: a2.id, qty: 1 }]))
await expectErr('reason required', /REASON_REQUIRED/, () => ret(s2, [{ sale_item_id: a2.id, qty: 1 }], { reason: ' ' }))
await expectErr('refund method required', /INVALID_INPUT/, () => ret(s2, [{ sale_item_id: a2.id, qty: 1 }], { refund_method: 'card' }))
for (const bad of [[], [{ sale_item_id: a2.id, qty: 0 }], [{ sale_item_id: a2.id, qty: -1 }], [{ sale_item_id: a2.id, qty: 'x' }], [{ qty: 1 }]])
  await expectErr(`bad items refused ${JSON.stringify(bad).slice(0, 40)}`, /INVALID_INPUT/, () => ret(s2, bad))
await expectErr('invoice with a return cannot be voided', /HAS_RETURN/, () => as(db, ADMIN, `select public.void_sale($1, 'x')`, [s1.id]))
check('failed void did not touch stock', (await stock(A.id)) === stockA)
await expectErr('nor get a new discount', /HAS_RETURN/, () => as(db, ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb)`, [s1.id, JSON.stringify({ custom: true, type: 'amount', value: 5 })]))
await expectOk('payment type can still be corrected', () => as(db, ADMIN, `select public.change_sale_payment($1, 'qr')`, [s1.id]))
await as(db, ADMIN, `select public.void_sale($1, 'x')`, [s2.id])
await expectErr('voided invoice refused', /ALREADY_VOIDED/, () => ret(s2, [{ sale_item_id: a2.id, qty: 1 }]))

console.log('discounts: pieces add up to exactly what was paid')
const s3 = await sell({ items: [{ product_id: A.id, qty: 3 }, { product_id: B.id, qty: 2 }, { product_id: C.id, qty: 1 }] })
const s3b = await rpc(ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb, $3::jsonb) as s`, [s3.id,
  JSON.stringify([{ sale_item_id: (await itemsOf(s3.id))[0].id, custom: true, type: 'percent', value: 7 }]), JSON.stringify({ custom: true, type: 'amount', value: 101 })])
let sum = 0
for (const it of await itemsOf(s3.id)) for (let k = 0; k < it.qty; k++) {
  const r = await ret(s3, [{ sale_item_id: it.id, qty: 1 }]); sum += r.total
  if (r.items[0].amount !== r.total || r.total > it.unit_price) check('refund per piece is sensible', false, JSON.stringify(r))
}
check('6 single returns = invoice total', sum === s3b.total, `${sum} vs ${s3b.total}`)
await expectErr('nothing left to return', /TOO_MANY: only 0/, async () => ret(s3, [{ sale_item_id: (await itemsOf(s3.id))[0].id, qty: 1 }]))
const s4 = await sell({ items: [{ product_id: C.id, qty: 1 }] })
await rpc(ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb) as s`, [s4.id, JSON.stringify({ custom: true, type: 'amount', value: C.price - 1 })])
check('almost free invoice refunds Rs 1', (await ret(s4, [{ sale_item_id: (await itemsOf(s4.id))[0].id, qty: 1 }])).total === 1)

console.log('bundles')
const bid = (await db.query(`insert into public.bundles (event_id, name, price) values ($1, 'Duo', $2) returning id`, [E, 2 * A.price + B.price - 77])).rows[0].id
await db.query(`insert into public.bundle_items (bundle_id, product_id, qty) values ($1, $2, 2), ($1, $3, 1)`, [bid, A.id, B.id])
const s5 = await sell({ items: [{ bundle_id: bid, qty: 2 }, { product_id: C.id, qty: 1 }] })
const comp = (await itemsOf(s5.id)).filter((i) => i.bundle_line_id)
const sA = await stock(A.id), sB = await stock(B.id)
await expectErr('one item of a bundle refused', /BUNDLE_LINE/, () => ret(s5, [{ sale_item_id: comp[0].id, qty: 1 }]))
const rb = await ret(s5, [{ bundle_line_id: comp[0].bundle_line_id, qty: 1 }])
check('one of two bundles: bundle price back', Math.abs(rb.total - (2 * A.price + B.price - 77)) <= 1 && rb.items.length === 2 && rb.items_count === 3, JSON.stringify(rb))
check('all bundle items back in stock', (await stock(A.id)) === sA + 2 && (await stock(B.id)) === sB + 1)
await expectErr('only one bundle left', /TOO_MANY: only 1 x "Duo"/, () => ret(s5, [{ bundle_line_id: comp[0].bundle_line_id, qty: 2 }]))
const rest = await ret(s5, [{ bundle_line_id: comp[0].bundle_line_id, qty: 1, damaged: true }, { sale_item_id: (await itemsOf(s5.id)).find((i) => !i.bundle_line_id).id, qty: 1 }])
check('everything returned = total', rb.total + rest.total === s5.total)

console.log('who can see it')
const seen = async (who) => (await as(db, who, `select (select count(*)::int from public.sale_returns) as r, (select count(*)::int from public.sale_return_items) as i`)).rows[0]
const all = await seen(ADMIN), own = await seen(CASHIER), other = await seen(CASHIER2)
check('admin all, cashier own invoices, others none', all.r > 0 && own.r === all.r && own.i === all.i && other.r === 0 && other.i === 0, JSON.stringify([all, own, other]))
await expectErr('nobody writes returns directly', /permission denied/, () => as(db, ADMIN, `delete from public.sale_returns`))
await expectErr('return_json is internal', /permission denied/, () => as(db, CASHIER2, `select public.return_json($1)`, [r1.id]))

console.log('reports and cash')
const d = (await as(db, ADMIN, `select * from public.daily_summary((now() at time zone 'UTC')::date, (now() at time zone 'UTC')::date, 'UTC')`)).rows[0]
const t = (await db.query(`select count(*)::int n, sum(total)::int total, sum(total) filter (where refund_method='cash')::int cash, sum(total) filter (where refund_method='bank')::int bank from public.sale_returns`)).rows[0]
check('daily summary has returns; sales total untouched', d.returns === t.n && Number(d.returned_total) === t.total && Number(d.refund_cash) === t.cash && Number(d.refund_bank) === t.bank
  && Number(d.total) === Number((await db.query(`select sum(total)::int x from public.sales where status = 'completed'`)).rows[0].x), JSON.stringify(d))
const ec = await rpc(ADMIN, `select public.expected_cash((now() at time zone 'UTC')::date, 'UTC') as s`)
check('cash refunds come off the expected cash, bank ones do not', ec.cash_refunds === t.cash && ec.expected === ec.opening_float + ec.cash_sales - t.cash, JSON.stringify(ec))
check('stock equals the stock history', (await ledgerOk()) === drift)
const audit = (await db.query(`select count(*)::int n from public.audit_log where action = 'sale.return' and actor_id = $1`, [ADMIN])).rows[0].n
check('every return is in the audit log', audit === t.n)
const gapsAfter = await gaps()
const rep = (await as(db, ADMIN, `select * from public.closing_stock_report($1)`, [E])).rows
check('closing report: received = sold + damaged + left', rep.length > 0 && rep.every((r) => gapsAfter.get(r.product_id) === gapsBefore.get(r.product_id)))
check('damaged returns show as damaged', rep.find((r) => r.product_id === A.id).damaged === 3 && rep.find((r) => r.product_id === B.id).damaged === 1)

console.log('re-run, close, reset')
await expectOk('migration runs again', () => db.exec(fs.readFileSync(path.join(REPO, 'migrations', '023_returns.sql'), 'utf8')))
await db.exec('begin')
await db.exec(fs.readFileSync(path.join(REPO, 'reset_test_data.sql'), 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, ''))
const zero = (await db.query(`select (select count(*)::int from public.sale_returns) r, (select last_return_no::int from public.events where id = $1) n, (select count(*)::int from public.stock_movements where type = 'return') m`, [E])).rows[0]
check('reset clears returns and keeps stock right', zero.r === 0 && zero.n === 0 && zero.m === 0 && (await ledgerOk()) === drift, JSON.stringify(zero))
await db.exec('rollback')
await as(db, ADMIN, `select public.settle_event_stock($1)`, [E])
const s6 = (await db.query(`select id from public.sales where invoice_no = $1 and event_id = $2`, [s1.invoice_no, E])).rows[0]
const late = await expectOk('return after the closing count', () => ret(s6, [{ sale_item_id: a1.id, qty: 1 }]))
await expectErr('then the event needs that unit counted', /STOCK_NOT_SETTLED/, () => as(db, ADMIN, `select public.close_event($1)`, [E]))
await as(db, ADMIN, `select public.settle_event_stock($1)`, [E])
const closed = (await as(db, ADMIN, `select * from public.close_event($1)`, [E])).rows[0]
check('closing summary has returns', closed.close_summary.returns === t.n + 1 && closed.close_summary.returned_total === t.total + late.total && closed.close_summary.closing_stock.damaged === 4)
await expectErr('closed event refused', /NO_OPEN_EVENT/, () => ret(s1, [{ sale_item_id: b1.id, qty: 1 }]))
summary()
