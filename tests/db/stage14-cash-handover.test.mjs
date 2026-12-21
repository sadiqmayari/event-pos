import { setup, as, expectErr, check, summary, ADMIN, CASHIER, CASHIER2 } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const prod = async (sku) => (await db.query(`select * from public.products where sku = $1`, [sku])).rows[0]
const sell = (who, extra) => as(db, who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), ...extra,
})]).then((r) => r.rows[0].s)
const board = async (who) => (await one(who, `select public.handover_board() as b`))[0].b
const DESK = CASHIER2
const PR = (await db.query(`select id from public.discount_reasons where name = 'PR'`)).rows[0].id
const FOC = (await db.query(`select id from public.discount_reasons where name = 'FOC'`)).rows[0].id

const mug = await prod('HOM-003')     // 550
const wallet = await prod('ACC-001')  // 1800

const cash1 = await sell(CASHIER, { payment_method: 'cash', cash_received: 2000, items: [{ product_id: wallet.id, qty: 1 }] })
const cash2 = await sell(CASHIER, { payment_method: 'cash', items: [{ product_id: mug.id, qty: 2 }] })
const card = await sell(CASHIER, { payment_method: 'card', items: [{ product_id: mug.id, qty: 1 }] })
const split = await sell(CASHIER, { payment_method: 'split', card_amount: 1000, items: [{ product_id: wallet.id, qty: 1 }, { product_id: mug.id, qty: 1 }] })

console.log('who may use the desk')
await expectErr('cashier without the tick cannot read the board', /NOT_AUTHORIZED/, () => board(DESK))
await expectErr('cashier without the tick cannot mark cash', /NOT_AUTHORIZED/, () => as(db, DESK, `select public.mark_cash_received($1)`, [[cash1.id]]))
await expectErr('cashier cannot give themselves the tick', /permission|row-level|0 rows|denied/i, async () => {
  const r = await as(db, DESK, `update public.profiles set can_collect = true where id = $1 returning id`, [DESK])
  if (!r.rows.length) throw new Error('0 rows')
})
await one(ADMIN, `update public.profiles set can_collect = true where id = $1`, [DESK])

console.log('the board')
let b = await board(DESK)
const pend = (id) => b.pending.find((x) => x.id === id)
check('desk sees the other cashier\'s cash invoices', Boolean(pend(cash1.id)) && Boolean(pend(cash2.id)))
check('card-only invoice is not waiting', !pend(card.id))
check('split invoice waits for its cash part only', pend(split.id)?.cash_amount === 1350, JSON.stringify(pend(split.id)))

console.log('marking')
const m1 = (await one(DESK, `select public.mark_cash_received($1) as r`, [[cash1.id, card.id]]))[0].r
check('marks only the cash invoice', m1.count === 1 && m1.amount === 1800, JSON.stringify(m1))
const m2 = (await one(DESK, `select public.mark_cash_received($1) as r`, [[cash1.id]]))[0].r
check('marking twice changes nothing', m2.count === 0)
const s1 = (await db.query(`select cash_received_at, cash_received_by_name from public.sales where id = $1`, [cash1.id])).rows[0]
check('stamped with time and desk name', Boolean(s1.cash_received_at) && s1.cash_received_by_name !== null)
const own = (await one(CASHIER, `select cash_received_at from public.sales where id = $1`, [cash1.id]))[0]
check('the cashier sees their invoice is handed in', Boolean(own?.cash_received_at))
b = await board(DESK)
check('received list shows it, pending no longer does', !pend(cash1.id) && b.received.some((x) => x.id === cash1.id))

await expectErr('undo needs a reason', /REASON_REQUIRED/, () => as(db, DESK, `select public.unmark_cash_received($1, '')`, [cash1.id]))
await one(DESK, `select public.unmark_cash_received($1, 'wrong invoice')`, [cash1.id])
b = await board(DESK)
check('undo puts it back to waiting', Boolean(pend(cash1.id)))

console.log('desk discounts (reasons: admin at the desk)')
const items1 = (await db.query(`select id from public.sale_items where sale_id = $1`, [cash1.id])).rows
await expectErr('cashier cannot adjust', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.adjust_sale_discounts($1, $2::jsonb)`, [cash1.id, JSON.stringify([{ sale_item_id: items1[0].id, reason_id: PR, value: 10, note: 'vip' }])]))
await expectErr('note is required', /NOTE_REQUIRED/, () => as(db, ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb)`, [cash1.id, JSON.stringify([{ sale_item_id: items1[0].id, reason_id: PR, value: 10, note: '' }])]))
const a1 = (await one(ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb) as s`, [cash1.id, JSON.stringify([{ sale_item_id: items1[0].id, reason_id: PR, value: 10, note: 'blogger' }])]))[0].s
check('PR 10% on the wallet: total 1800 → 1620', a1.total === 1620 && a1.line_discount_total === 180 && a1.items[0].discount_reason_name === 'PR', JSON.stringify({ t: a1.total }))
check('cash to hand in drops, change recomputed (2000 received → 380 change)', a1.cash_amount === 1620 && a1.change_due === 380)
check('original total and editor kept', a1.original_total === 1800 && Boolean(a1.adjusted_at))
const a2 = (await one(ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb) as s`, [cash1.id, JSON.stringify({ reason_id: PR, value: 50, note: 'manager ok' })]))[0].s
check('bill PR 50% on top: 1620 → 810, line discount kept', a2.total === 810 && a2.bill_discount_amount === 810 && a2.line_discount_total === 180)
const a3 = (await one(DESK, `select public.adjust_sale_discounts($1, $2::jsonb, '{"clear":true}'::jsonb) as s`, [cash1.id, JSON.stringify([{ sale_item_id: items1[0].id, clear: true }])]))[0].s
check('clearing both gives back the full 1800, original stays 1800', a3.total === 1800 && a3.cash_amount === 1800 && a3.original_total === 1800)

const splitItems = (await db.query(`select id, product_id from public.sale_items where sale_id = $1`, [split.id])).rows
const wl = splitItems.find((i) => i.product_id === wallet.id)
const sp = (await one(ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb) as s`, [split.id, JSON.stringify([{ sale_item_id: wl.id, reason_id: PR, value: 10, note: 'pr' }])]))[0].s
check('split: card part kept, cash part drops 1350 → 1170', sp.card_amount === 1000 && sp.cash_amount === 1170 && sp.total === 2170)
await expectErr('split total cannot go below its card part', /BELOW_CARD_PART/, () =>
  as(db, ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb)`, [split.id, JSON.stringify([{ sale_item_id: wl.id, reason_id: FOC, note: 'free' }])]))

const disc = await one(ADMIN, `select * from public.discount_report(current_date, current_date, 'UTC')`)
check('desk discount shows in the discount report', disc.some((d) => d.reason === 'PR' && d.note === 'pr'))
const audit = (await db.query(`select count(*)::int n from public.audit_log where action = 'sale.adjust'`)).rows[0].n
check('every change audited', audit === 4)

await one(DESK, `select public.mark_cash_received($1)`, [[cash2.id]])
const c2items = (await db.query(`select id from public.sale_items where sale_id = $1`, [cash2.id])).rows
await expectErr('received invoice is locked', /ALREADY_RECEIVED/, () =>
  as(db, ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb)`, [cash2.id, JSON.stringify([{ sale_item_id: c2items[0].id, reason_id: PR, value: 10, note: 'late' }])]))
await expectErr('card-only invoice cannot be adjusted at the desk', /NOT_CASH/, () => as(db, DESK, `select public.adjust_sale_discounts($1, '[]'::jsonb)`, [card.id]))


console.log('admin sales are already collected')
const adminSale = await sell(ADMIN, { payment_method: 'cash', items: [{ product_id: mug.id, qty: 1 }] })
const as1 = (await db.query(`select cash_received_at, cash_received_by_name from public.sales where id = $1`, [adminSale.id])).rows[0]
check('admin cash sale is stamped received at creation', Boolean(as1.cash_received_at) && as1.cash_received_by_name === 'Ayesha Admin')
b = await board(DESK)
check('admin sale never waits on the board', !pend(adminSale.id) && b.received.some((x) => x.id === adminSale.id))

console.log('voids and bundles')
await one(ADMIN, `select public.void_sale($1, 'customer returned')`, [cash2.id])
b = await board(DESK)
check('voided after hand-over is flagged', b.voided_after.some((x) => x.id === cash2.id && x.cash_amount === 1100))
await one(ADMIN, `select public.void_sale($1, 'test')`, [cash1.id])
b = await board(DESK)
check('voided waiting invoice drops off the board', !pend(cash1.id))

const bun = (await one(ADMIN, `insert into public.bundles (name, price) values ('Pair', 2000) returning id`))[0].id
await one(ADMIN, `insert into public.bundle_items (bundle_id, product_id, qty) values ($1, $2, 1), ($1, $3, 1)`, [bun, wallet.id, mug.id])
const bs = await sell(CASHIER, { payment_method: 'cash', items: [{ bundle_id: bun, qty: 1, unit_price: 2000 }] })
const bl = (await db.query(`select id from public.sale_items where sale_id = $1`, [bs.id])).rows[0]
await expectErr('bundle lines cannot get a desk discount', /BUNDLE_LINE/, () =>
  as(db, ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb)`, [bs.id, JSON.stringify([{ sale_item_id: bl.id, reason_id: PR, value: 10, note: 'x' }])]))
const bb = (await one(ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb) as s`, [bs.id, JSON.stringify({ reason_id: PR, value: 10, note: 'bundle bill' })]))[0].s
check('but a bill discount on a bundle sale works (2000 → 1800)', bb.total === 1800)

console.log('closed event')
const E1 = (await db.query(`select public.current_event_id() as id`)).rows[0].id
await one(ADMIN, `select public.settle_event_stock($1)`, [E1])
await one(ADMIN, `select public.close_event($1)`, [E1])
await expectErr('nothing can be marked once the event is closed', /NO_OPEN_EVENT|EVENT/, () => as(db, DESK, `select public.mark_cash_received($1)`, [[bs.id]]))
await expectErr('nor adjusted', /EVENT_CLOSED/, () => as(db, DESK, `select public.adjust_sale_discounts($1, '[]'::jsonb)`, [bs.id]))
summary()
