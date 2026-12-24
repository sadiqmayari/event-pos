import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER, CASHIER2 } from './harness.mjs'

const db = await setup()
const TZ = 'Asia/Karachi'
const val = async (who, sql, p) => (await as(db, who, sql, p)).rows[0].s
const sell = (who, extra) => val(who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), payment_method: 'cash', ...extra })])
const [today, yesterday] = Object.values((await db.query(`select (now() at time zone $1)::date::text a, ((now() at time zone $1)::date - 1)::text b`, [TZ])).rows[0])
const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const P = (await db.query(`select id, price::int from public.products where event_id = $1 and stock_qty > 15 and price > 150 order by name limit 1`, [E])).rows[0]
const T = P.price
const items = [{ product_id: P.id, qty: 1 }]
const exp = (day = today) => val(ADMIN, `select public.expected_cash($1::date, $2) as s`, [day, TZ])
const row = async (who, day = today) => {
  const r = (await as(db, ADMIN, `select * from public.cashier_summary($1::date, $2)`, [day, TZ])).rows.find((x) => x.cashier_id === who)
  return r && { cash: Number(r.cash), floats: Number(r.floats), collected: Number(r.collected), owes: Number(r.outstanding), at: r.last_collection_at }
}
const receive = (...ids) => as(db, ADMIN, `select public.mark_cash_received($1::uuid[])`, [ids])
const cash = (type, amount, who = ADMIN, cashier = CASHIER) => as(db, who, `select public.record_cashier_cash($1, $2::date, $3, $4, $5)`, [cashier, today, TZ, type, amount])
const eq = (name, got, want) => check(name, Object.entries(want).every(([k, v]) => got[k] === v), JSON.stringify(got))
await as(db, ADMIN, `select public.update_event($1, 'E', $2::date, 4, 1000)`, [E, yesterday])

console.log('only received cash is counted')
const a = await sell(CASHIER, { items }), b = await sell(CASHIER, { items })
await sell(CASHIER, { payment_method: 'qr', items })
const part = await sell(CASHIER2, { payment_method: 'qr_cash', qr_amount: 100, items })
eq('nothing received yet', await exp(), { opening_float: 1000, cash_sales: 0, waiting: 3 * T - 100, waiting_invoices: 3, expected: 1000 })
eq('cashier owes it all', await row(CASHIER), { cash: 2 * T, collected: 0, owes: 2 * T, at: null })
await receive(a.id)
eq('one received: counted; the rest waits', await exp(), { cash_sales: T, cash_invoices: 1, waiting: 2 * T - 100, waiting_invoices: 2, expected: 1000 + T })
eq('cashier table follows the Collect cash screen', await row(CASHIER), { cash: 2 * T, collected: T, owes: T })
await receive(b.id, part.id)
eq('all received', await exp(), { cash_sales: 3 * T - 100, waiting: 0, expected: 1000 + 3 * T - 100 })
eq('nobody owes', await row(CASHIER), { collected: 2 * T, owes: 0 })
eq('QR + cash: only the cash part', await row(CASHIER2), { collected: T - 100, owes: 0 })
await as(db, ADMIN, `select public.unmark_cash_received($1, 'mistake')`, [b.id])
eq('undo puts it back to waiting', await exp(), { cash_sales: 2 * T - 100, waiting: T })

console.log('admin sales, voids, payment changes, refunds')
const own = await sell(ADMIN, { items })
eq('admin sale counts at once', await exp(), { cash_sales: 3 * T - 100, waiting: T })
await as(db, ADMIN, `select public.void_sale($1, 'redo')`, [own.id])
eq('voided after hand-over leaves the count', await exp(), { cash_sales: 2 * T - 100 })
await as(db, ADMIN, `select public.change_sale_payment($1, 'qr')`, [b.id])
eq('changed to QR: no longer waiting', await exp(), { waiting: 0 })
const it = (await db.query(`select id from public.sale_items where sale_id = $1`, [a.id])).rows[0].id
await as(db, ADMIN, `select public.create_return($1::jsonb)`, [JSON.stringify({ id: crypto.randomUUID(), sale_id: a.id, refund_method: 'cash', reason: 'x', items: [{ sale_item_id: it, qty: 1 }] })])
eq('cash refund comes off', await exp(), { cash_refunds: T, expected: 1000 + 2 * T - 100 - T })
eq('a refund does not change what the cashier owes', await row(CASHIER), { collected: T, owes: 0 })

console.log('cash received on another day')
const old = await sell(CASHIER2, { offline: true, client_created_at: `${yesterday}T12:00:00+05:00`, items })
eq('yesterday: waiting, not counted', await exp(yesterday), { cash_sales: 0, waiting: T, expected: 1000 })
const before = await exp()
await receive(old.id)
eq('yesterday stays as counted', await exp(yesterday), { cash_sales: 0, waiting: 0, expected: 1000 })
check('it counts today, when it was received', (await exp()).cash_sales === before.cash_sales + T)
eq('in the table it settles the day it was sold', await row(CASHIER2, yesterday), { cash: T, collected: T, owes: 0 })

console.log('floats')
const f0 = (await exp()).expected
await cash('float', 500)
eq('float is owed by the cashier', await row(CASHIER), { floats: 500, owes: 500 })
check('and is out of the drawer', (await exp()).expected === f0 - 500)
await cash('float_return', 300)
eq('part given back', await row(CASHIER), { floats: 200, owes: 200 })
await expectErr('cannot give back more than they have', /has Rs 200 of float/, () => cash('float_return', 201))
await expectErr('nor zero', /INVALID_INPUT/, () => cash('float_return', 0))
await expectErr('nor someone without a float', /has Rs 0 of float/, () => cash('float_return', 10, ADMIN, CASHIER2))
const chk = await val(ADMIN, `select public.close_event_checks($1) as s`, [E])
check('closing check: only the open float is left', chk.cash_outstanding.length === 1 && chk.cash_outstanding[0].outstanding === 200, JSON.stringify(chk.cash_outstanding))
await cash('float_return', 200)
check('drawer is whole again', (await exp()).expected === f0)
check('closing check is clean', (await val(ADMIN, `select public.close_event_checks($1) as s`, [E])).cash_outstanding.length === 0)
await expectErr('lump-sum collection is refused', /USE_COLLECT_SCREEN/, () => cash('collection', 100))
await expectErr('cashier cannot record floats', /NOT_AUTHORIZED/, () => cash('float', 1, CASHIER))
const saved = (await as(db, ADMIN, `select * from public.record_cash_count($1::date, $2, $3)`, [today, TZ, f0 - 50])).rows[0]
check('saved count uses the same expected cash', Number(saved.expected_cash) === f0 && Number(saved.difference) === -50)
check('cashier sees only their own row', (await as(db, CASHIER, `select * from public.cashier_summary($1::date, $2)`, [today, TZ])).rows.length === 1)
await expectErr('cashier cannot read the drawer', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.expected_cash($1::date, $2)`, [today, TZ]))
await expectErr('logged-out users get nothing', /permission denied/, () => as(db, null, `select * from public.cashier_summary($1::date, $2)`, [today, TZ]))

console.log('old events and running again')
const sql = fs.readFileSync(path.join(REPO, 'migrations', '024_cash_by_invoice.sql'), 'utf8')
await expectOk('migration runs again', () => db.exec(sql))
check('open event keeps the new way', (await db.query(`select cash_by_invoice c from public.events where id = $1`, [E])).rows[0].c === true)
const now = JSON.stringify(await exp())
await as(db, ADMIN, `select public.settle_event_stock($1)`, [E])
await as(db, ADMIN, `select public.close_event($1)`, [E])
await db.exec(sql)
check('after closing, its figures stay the same', JSON.stringify(await val(ADMIN, `select public.expected_cash($1::date, $2, $3) as s`, [today, TZ, E])) === now)
await db.query(`alter table public.events alter column cash_by_invoice drop not null`)
await db.query(`update public.events set cash_by_invoice = null`)
await db.exec(sql)
check('an event closed before this change uses the old way', (await db.query(`select cash_by_invoice c from public.events where id = $1`, [E])).rows[0].c === false)
const cashSales = Number((await db.query(`select sum(cash_amount)::int x from public.sales where status = 'completed' and not synced_from_offline`)).rows[0].x)
check('old way = all cash sales of the day', (await val(ADMIN, `select public.expected_cash($1::date, $2, $3) as s`, [today, TZ, E])).cash_sales === cashSales)
summary()
