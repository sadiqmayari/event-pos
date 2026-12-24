import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const TZ = 'Asia/Karachi'
const val = async (who, sql, p) => (await as(db, who, sql, p)).rows[0].s
const days = Object.values((await db.query(`select ((now() at time zone $1)::date - 2)::text a, ((now() at time zone $1)::date - 1)::text b, (now() at time zone $1)::date::text c, ((now() at time zone $1)::date + 1)::text d`, [TZ])).rows[0])
const [d1, d2, today, tomorrow] = days
const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const P = (await db.query(`select id, price::int from public.products where event_id = $1 and stock_qty > 15 and price > 400 order by name limit 1`, [E])).rows[0]
const T = P.price
await as(db, ADMIN, `select public.update_event($1, 'E', $2::date, 4, 1000)`, [E, d1])
const exp = (day) => val(ADMIN, `select public.expected_cash($1::date, $2, $3) as s`, [day, TZ, E])
// a cash sale whose cash was received on the given day
const sale = async (day) => {
  const s = await val(CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), payment_method: 'cash', items: [{ product_id: P.id, qty: 1 }] })])
  await as(db, ADMIN, `select public.mark_cash_received(array[$1]::uuid[])`, [s.id])
  await db.query(`update public.sales set created_at = ($2 || ' 12:00+05')::timestamptz, cash_received_at = ($2 || ' 13:00+05')::timestamptz where id = $1`, [s.id, day])
  return s
}
const count = async (day, n) => { const r = (await as(db, ADMIN, `select * from public.record_cash_count($1::date, $2, $3)`, [day, TZ, n])).rows[0]; return Number(r.difference) }
const hand = (day, n, to = 'Faizan', { id = crypto.randomUUID(), who = ADMIN } = {}) => as(db, who, `select * from public.record_cash_handover($1, $2::date, $3, $4, $5)`, [id, day, TZ, n, to]).then((r) => r.rows[0])
const eq = (name, got, want) => check(name, Object.entries(want).every(([k, v]) => got?.[k] === v), JSON.stringify(got))

console.log('the owner\'s day: count, then hand over')
await sale(d1); await sale(d1)
const X = 1000 + 2 * T
eq('before counting', await exp(d1), { opening_float: 1000, carried: false, expected: X, handed_over: 0, left: X, count: null })
await expectErr('more than the records show is refused', /NOT_ENOUGH.*save a cash count first/, () => hand(d1, X + 100))
check('220 over', (await count(d1, X + 220)) === 220)
eq('counted: the drawer has what was counted', await exp(d1), { expected: X, left: X + 220 })
const id = crypto.randomUUID()
const h = await expectOk('now the larger amount can be handed over', () => hand(d1, X + 100, '  Faizan bhai ', { id }))
check('who took it is kept', h.paid_to === 'Faizan bhai' && h.recorded_by_name === 'Ayesha Admin')
await hand(d1, X + 100, 'Faizan bhai', { id })
let s = await exp(d1)
eq('double tap records once; Rs 120 is left', s, { handed_over: X + 100, left: 120, expected: X })
eq('the count still stands', s.count, { counted: X + 220, difference: 220, handed_since: X + 100, moved_since: 0 })
eq('next day opens with the 120', await exp(d2), { opening_float: 120, carried: true, expected: 120, left: 120, count: null })

console.log('counting again')
check('after the hand-over: 120 in the drawer is still 220 over for the day', (await count(d1, 120)) === 220)
eq('nothing changed', await exp(d1), { left: 120 })
check('a corrected recount replaces the first one', (await count(d1, 100)) === 200 && (await exp(d1)).left === 100 && (await exp(d2)).opening_float === 100)
await count(d1, 120)

console.log('later days')
await sale(d2)
check('day 2 counted 50 short', (await count(d2, 120 + T - 50)) === -50)
await sale(d2)
s = await exp(d2)
eq('cash that came in after the count is shown', s.count, { moved_since: T, handed_since: 0 })
eq('and is in the drawer', s, { left: 120 + 2 * T - 50 })
eq('today opens with it', await exp(today), { opening_float: 120 + 2 * T - 50, cash_sales: 0 })
const late = await hand(d2, T)
eq('a hand-over entered late for yesterday lowers today\'s opening', await exp(today), { opening_float: 120 + T - 50 })
await as(db, ADMIN, `select public.record_cashier_cash($1, $2::date, $3, 'float', 100)`, [CASHIER, today, TZ])
eq('float given today leaves the drawer', await exp(today), { left: 20 + T - 50 })
await expectErr('yesterday\'s cash that was used today cannot be handed over', /NOT_ENOUGH/, () => hand(d2, 120 + T - 50))
await as(db, ADMIN, `select public.cancel_cash_handover($1, 'wrong amount')`, [late.id])
eq('cancelled hand-over is back in the drawer', await exp(today), { opening_float: 120 + 2 * T - 50 })
await as(db, ADMIN, `select public.cancel_cash_handover($1, 'again')`, [late.id])
eq('cancelling twice does nothing more', await exp(today), { opening_float: 120 + 2 * T - 50 })
check('cancelled one stays on record', (await db.query(`select cancel_reason r from public.cash_handovers where id = $1`, [late.id])).rows[0].r === 'wrong amount')

console.log('checks')
for (const [n, a] of [['zero', [today, 0]], ['negative', [today, -5]], ['no name', [today, 5, ' ']], ['future day', [tomorrow, 5]]]) await expectErr(`${n} refused`, /INVALID_INPUT/, () => hand(...a))
await expectErr('cancel needs a reason', /REASON_REQUIRED/, () => as(db, ADMIN, `select public.cancel_cash_handover($1, ' ')`, [h.id]))
await expectErr('cashier cannot hand over', /NOT_AUTHORIZED/, () => hand(today, 5, 'x', { who: CASHIER }))
await expectErr('cashier cannot cancel', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.cancel_cash_handover($1, 'x')`, [h.id]))
await expectErr('logged-out users cannot', /permission denied/, () => hand(today, 5, 'x', { who: null }))
check('cashier cannot see hand-overs', (await as(db, CASHIER, `select * from public.cash_handovers`)).rows.length === 0)
await expectErr('nobody writes them directly', /permission denied/, () => as(db, ADMIN, `delete from public.cash_handovers`))
const audit = (await db.query(`select action, count(*)::int n from public.audit_log where action like 'cash.paid_out%' group by 1 order by 1`)).rows
check('audit log has them', JSON.stringify(audit) === JSON.stringify([{ action: 'cash.paid_out', n: 2 }, { action: 'cash.paid_out_cancelled', n: 1 }]), JSON.stringify(audit))

console.log('running again, old events, reset')
const before = JSON.stringify([await exp(d1), await exp(d2), await exp(today)])
await expectOk('migration runs again', () => db.exec(fs.readFileSync(path.join(REPO, 'migrations', '025_cash_handovers.sql'), 'utf8')))
check('same figures after it', JSON.stringify([await exp(d1), await exp(d2), await exp(today)]) === before)
await db.exec('begin')
await db.exec(fs.readFileSync(path.join(REPO, 'reset_test_data.sql'), 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, ''))
check('test reset clears hand-overs', (await exp(today)).left === 1000 && (await db.query(`select count(*)::int n from public.cash_handovers`)).rows[0].n === 0)
await db.exec('rollback')
await db.query(`update public.events set cash_by_invoice = false`)
const old = await exp(d2)
check('older events keep the fixed opening cash and no carry-over', old.opening_float === 1000 && old.expected === 1000 + 2 * T && !('left' in old), JSON.stringify(old))
summary()
