import { setup, as, expectErr, check, summary, ADMIN, CASHIER, CASHIER2 } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const mug = (await db.query(`select id from public.products where sku = 'HOM-003'`)).rows[0].id   // 550
const kurta = (await db.query(`select id from public.products where sku = 'APP-001'`)).rows[0].id // 2450
const reason = async (name) => (await db.query(`select * from public.discount_reasons where name = $1`, [name])).rows[0]
const sell = (who, extra) => as(db, who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), payment_method: 'card', ...extra,
})]).then((r) => r.rows[0].s)

const FOC = await reason('FOC')
const PR = await reason('PR')
check('FOC and PR reasons exist', FOC?.kind === 'free' && PR?.kind === 'percent')

console.log('admin manages reasons and permissions')
const staff = (await one(ADMIN, `insert into public.discount_reasons (name, kind, default_value, max_value, applies_to) values ('Staff', 'percent', 10, 20, 'bill') returning *`))[0]
check('admin creates a reason', staff.max_value == 20)
await expectErr('cashier cannot create reasons', /row-level security|permission/, () => as(db, CASHIER, `insert into public.discount_reasons (name, kind) values ('Mine', 'amount')`))
const selfGrant = await one(CASHIER, `update public.profiles set can_discount = true where id = $1 returning id`, [CASHIER])
check('cashier cannot give themselves discount permission', selfGrant.length === 0)

console.log('permission')
const foc = { product_id: mug, qty: 1, discount_reason_id: FOC.id, discount_note: 'Gift for guest' }
await expectErr('cashier without permission is refused', /DISCOUNT_NOT_ALLOWED/, () => sell(CASHIER, { items: [foc] }))
await one(ADMIN, `update public.profiles set can_discount = true where id = $1`, [CASHIER])
const s1 = await sell(CASHIER, { items: [foc, { product_id: kurta, qty: 1 }] })
check('FOC makes the item free, keeps reason + note', s1.total === 2450 && s1.items.find((i) => i.discount_reason_name === 'FOC')?.discount_note === 'Gift for guest')
const sAdmin = await sell(ADMIN, { items: [{ ...foc }] })
check('admins can always discount', sAdmin.total === 0)

console.log('rules')
await expectErr('free-form discount (no reason) refused', /DISCOUNT_REASON_REQUIRED/, () =>
  sell(CASHIER, { items: [{ product_id: mug, qty: 1, discount_type: 'amount', discount_value: 50 }] }))
await expectErr('note required', /DISCOUNT_NOTE_REQUIRED/, () => sell(CASHIER, { items: [{ ...foc, discount_note: ' ' }] }))
await expectErr('FOC is item-only, not for the whole bill', /can only be used on single items/, () =>
  sell(CASHIER, { items: [{ product_id: mug, qty: 1 }], bill_discount_reason_id: FOC.id, bill_discount_note: 'x y' }))
await expectErr('cap enforced (Staff max 20%)', /at most 20/, () =>
  sell(CASHIER, { items: [{ product_id: kurta, qty: 1 }], bill_discount_reason_id: staff.id, bill_discount_type: 'percent', bill_discount_value: 30, bill_discount_note: 'staff buy' }))
const s2 = await sell(CASHIER, { items: [{ product_id: kurta, qty: 1 }], bill_discount_reason_id: PR.id, bill_discount_value: 10, bill_discount_note: 'Blogger visit' })
check('PR 10% on the bill with reason + note stored', s2.total === 2205 && s2.bill_discount_reason_name === 'PR' && s2.bill_discount_note === 'Blogger visit')
await one(ADMIN, `update public.discount_reasons set active = false where id = $1`, [PR.id])
await expectErr('switched-off reason refused', /switched off/, () =>
  sell(CASHIER, { items: [{ product_id: kurta, qty: 1 }], bill_discount_reason_id: PR.id, bill_discount_value: 10, bill_discount_note: 'again' }))
await expectErr('another cashier without permission refused', /DISCOUNT_NOT_ALLOWED/, () => sell(CASHIER2, { items: [foc] }))

console.log('report')
const today = (await db.query(`select current_date::text d`)).rows[0].d
const rep = await one(ADMIN, `select * from public.discount_report($1::date, $1::date, 'UTC')`, [today])
check('discount report lists FOC lines and the PR bill discount with notes',
  rep.filter((r) => r.reason === 'FOC').length === 2 && rep.some((r) => r.reason === 'PR' && r.level === 'bill' && r.note === 'Blogger visit'), JSON.stringify(rep))
await expectErr('cashiers cannot read the discount report', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select * from public.discount_report(current_date, current_date, 'UTC')`))
summary()
