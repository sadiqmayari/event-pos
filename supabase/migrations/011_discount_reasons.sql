-- =====================================================================
-- Event POS — 011: discounts only through admin-defined reasons
--   * admins create reasons (FOC, PR, Staff…): free / percent / amount, an optional cap,
--     where they apply (item line, whole bill, both), active on/off
--   * admins switch discounting on per user (profiles.can_discount); admins always may
--   * every discount needs a reason AND a note; free-form discounts are refused
-- =====================================================================

create table public.discount_reasons (
  id             uuid primary key default gen_random_uuid(),
  name           text not null unique check (length(trim(name)) > 0),
  kind           text not null check (kind in ('free', 'percent', 'amount')),
  default_value  numeric(12, 2) check (default_value is null or default_value >= 0),
  max_value      numeric(12, 2) check (max_value is null or max_value >= 0),
  applies_to     text not null default 'both' check (applies_to in ('line', 'bill', 'both')),
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  check (kind <> 'percent' or max_value is null or max_value <= 100)
);

insert into public.discount_reasons (name, kind, default_value, max_value, applies_to) values
  ('FOC', 'free', null, null, 'line'),
  ('PR', 'percent', 10, 100, 'both');

alter table public.profiles add column can_discount boolean not null default false;
grant update (can_discount) on public.profiles to authenticated;   -- RLS: admins only

alter table public.sale_items
  add column discount_reason_id uuid references public.discount_reasons (id),
  add column discount_reason_name text,
  add column discount_note text;
alter table public.sales
  add column bill_discount_reason_id uuid references public.discount_reasons (id),
  add column bill_discount_reason_name text,
  add column bill_discount_note text;

alter table public.discount_reasons enable row level security;
grant select on public.discount_reasons to authenticated;
grant insert (name, kind, default_value, max_value, applies_to, active) on public.discount_reasons to authenticated;
grant update (name, kind, default_value, max_value, applies_to, active) on public.discount_reasons to authenticated;
create policy discount_reasons_select on public.discount_reasons for select to authenticated using ((select public.is_staff()));
create policy discount_reasons_insert on public.discount_reasons for insert to authenticated with check ((select public.is_admin()));
create policy discount_reasons_update on public.discount_reasons for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Validates one discount; returns {type, value, reason_id, reason_name, note} or null when there is none.
create or replace function public.check_discount(p_reason text, p_type text, p_value numeric, p_note text, p_where text, p_cashier uuid, p_enforce boolean)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.discount_reasons; v_allowed boolean; v_value numeric;
begin
  if nullif(p_reason, '') is null then
    if coalesce(p_value, 0) = 0 then return null; end if;
    raise exception 'DISCOUNT_REASON_REQUIRED: choose a discount reason (FOC, PR…)';
  end if;
  begin
    select * into r from public.discount_reasons where id = p_reason::uuid;
  exception when others then
    raise exception 'INVALID_DISCOUNT: unknown discount reason';
  end;
  if r.id is null then raise exception 'INVALID_DISCOUNT: unknown discount reason'; end if;
  if not r.active then raise exception 'INVALID_DISCOUNT: the reason "%" is switched off', r.name; end if;
  if r.applies_to <> 'both' and r.applies_to <> p_where then
    raise exception 'INVALID_DISCOUNT: "%" can only be used on %', r.name, case when r.applies_to = 'line' then 'single items' else 'the whole bill' end;
  end if;
  if p_enforce then
    select (role = 'admin' or can_discount) and active into v_allowed from public.profiles where id = p_cashier;
    if not coalesce(v_allowed, false) then
      raise exception 'DISCOUNT_NOT_ALLOWED: you are not allowed to give discounts. Ask an admin.';
    end if;
  end if;
  if coalesce(length(trim(p_note)), 0) < 2 then
    raise exception 'DISCOUNT_NOTE_REQUIRED: write a note for the % discount', r.name;
  end if;

  if r.kind = 'free' then
    return jsonb_build_object('type', 'percent', 'value', 100, 'reason_id', r.id, 'reason_name', r.name, 'note', trim(p_note));
  end if;
  v_value := coalesce(p_value, r.default_value, 0);
  if v_value <= 0 then raise exception 'INVALID_DISCOUNT: enter a discount for %', r.name; end if;
  if r.max_value is not null and v_value > r.max_value then
    raise exception 'INVALID_DISCOUNT: % allows at most %', r.name, case when r.kind = 'percent' then r.max_value || '%' else 'Rs ' || r.max_value end;
  end if;
  return jsonb_build_object('type', r.kind, 'value', v_value, 'reason_id', r.id, 'reason_name', r.name, 'note', trim(p_note));
end $$;

-- process_sale with reason-checked discounts. p_enforce_permission = false only for the
-- internal test-data generator; the app always goes through create_sale (enforced).
drop function if exists public.process_sale(jsonb, uuid, timestamptz);
create function public.process_sale(p jsonb, p_cashier uuid, p_created_at timestamptz default now(), p_enforce_permission boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_offline boolean := coalesce((p ->> 'offline')::boolean, false);
  v_client_at timestamptz := nullif(p ->> 'client_created_at', '')::timestamptz;
  v_event uuid; v_ev public.events; v_cashier_name text;
  v_item jsonb; v_prod public.products; v_qty int; v_price bigint; v_gross bigint; v_disc bigint; v_d jsonb;
  v_subtotal bigint := 0; v_line_disc bigint := 0;
  v_bill jsonb; v_bill_disc bigint; v_total bigint;
  v_method text := p ->> 'payment_method';
  v_cash_received bigint := nullif(p ->> 'cash_received', '')::numeric;
  v_card bigint := coalesce(nullif(p ->> 'card_amount', '')::numeric, 0);
  v_cash bigint; v_change bigint := 0; v_invoice bigint; v_items_count int := 0;
  v_short jsonb := '[]'::jsonb; v_changed jsonb := '[]'::jsonb; v_lines jsonb := '[]'::jsonb;
  v_req jsonb; v_line jsonb; r record;
begin
  begin
    v_id := (p ->> 'id')::uuid;
  exception when others then
    raise exception 'INVALID_INPUT: sale id must be a uuid';
  end;
  if v_id is null then raise exception 'INVALID_INPUT: sale id is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  if exists (select 1 from public.sales where id = v_id) then return public.sale_json(v_id); end if;

  begin
    v_event := nullif(p ->> 'event_id', '')::uuid;
  exception when others then
    raise exception 'INVALID_INPUT: bad event id';
  end;
  v_event := coalesce(v_event, public.current_event_id());
  if v_event is null then raise exception 'NO_OPEN_EVENT: no event is open. An admin must start an event first.'; end if;
  select * into v_ev from public.events where id = v_event for update;
  if v_ev.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v_ev.status = 'closed' and not (v_offline and v_client_at is not null and v_client_at < v_ev.closed_at) then
    raise exception 'EVENT_CLOSED: the event "%" is closed; no more sales can be recorded in it', v_ev.name;
  end if;

  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') = 0 then raise exception 'EMPTY_CART: the cart is empty'; end if;
  if v_method is null or v_method not in ('cash', 'card', 'split') then raise exception 'INVALID_INPUT: payment method must be cash, card or split'; end if;
  select full_name into v_cashier_name from public.profiles where id = p_cashier;
  if v_cashier_name is null then raise exception 'NOT_AUTHORIZED: unknown cashier'; end if;

  for v_item in select value from jsonb_array_elements(p -> 'items') loop
    begin
      v_qty := (v_item ->> 'qty')::int;
      perform (v_item ->> 'product_id')::uuid;
    exception when others then
      raise exception 'INVALID_INPUT: each item needs a product id and a whole-number quantity';
    end;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_INPUT: quantity must be at least 1'; end if;
  end loop;
  select jsonb_agg(jsonb_build_object('product_id', pid, 'qty', qty) order by pid) into v_req
    from (select (x ->> 'product_id')::uuid as pid, sum((x ->> 'qty')::int)::int as qty
            from jsonb_array_elements(p -> 'items') x group by 1) t;

  perform 1 from public.products where id in (select product_id from jsonb_to_recordset(v_req) as t(product_id uuid, qty int)) order by id for update;
  for r in select q.product_id, q.qty, pr.id as found, pr.name, pr.stock_qty, pr.active, pr.event_id
             from jsonb_to_recordset(v_req) as q(product_id uuid, qty int) left join public.products pr on pr.id = q.product_id loop
    if r.found is null or r.event_id <> v_event then raise exception 'PRODUCT_NOT_FOUND: a product in the cart is not part of this event'; end if;
    if not r.active and not v_offline then raise exception 'PRODUCT_INACTIVE: "%" is no longer for sale', r.name; end if;
    if r.stock_qty < r.qty then
      v_short := v_short || jsonb_build_object('product_id', r.product_id, 'name', r.name, 'requested', r.qty, 'available', r.stock_qty);
    end if;
  end loop;
  if jsonb_array_length(v_short) > 0 then
    raise exception 'INSUFFICIENT_STOCK: not enough stock for %',
      (select string_agg(x ->> 'name', ', ') from jsonb_array_elements(v_short) x) using detail = v_short::text;
  end if;

  for v_item in select value from jsonb_array_elements(p -> 'items') loop
    select * into v_prod from public.products where id = (v_item ->> 'product_id')::uuid;
    v_qty := (v_item ->> 'qty')::int;
    if v_offline then
      v_price := coalesce(nullif(v_item ->> 'unit_price', '')::numeric, v_prod.price);
    else
      v_price := v_prod.price;
      if v_item ? 'unit_price' and (v_item ->> 'unit_price')::numeric <> v_prod.price then
        v_changed := v_changed || jsonb_build_object('product_id', v_prod.id, 'name', v_prod.name,
          'old_price', (v_item ->> 'unit_price')::numeric, 'new_price', v_prod.price);
      end if;
    end if;
    if v_price < 0 then raise exception 'INVALID_INPUT: price cannot be negative'; end if;
    v_gross := v_price * v_qty;
    v_d := public.check_discount(v_item ->> 'discount_reason_id', v_item ->> 'discount_type',
             nullif(v_item ->> 'discount_value', '')::numeric, v_item ->> 'discount_note', 'line', p_cashier, p_enforce_permission);
    v_disc := case when v_d is null then 0 else public.calc_discount(v_gross, v_d ->> 'type', (v_d ->> 'value')::numeric) end;
    v_subtotal := v_subtotal + (v_gross - v_disc);
    v_line_disc := v_line_disc + v_disc;
    v_items_count := v_items_count + v_qty;
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_prod.id, 'name', v_prod.name, 'sku', v_prod.sku, 'category', v_prod.category,
      'unit_price', v_price, 'qty', v_qty, 'discount_amount', v_disc, 'line_total', v_gross - v_disc,
      'discount_type', v_d ->> 'type', 'discount_value', (v_d ->> 'value')::numeric,
      'reason_id', v_d ->> 'reason_id', 'reason_name', v_d ->> 'reason_name', 'note', v_d ->> 'note');
  end loop;
  if jsonb_array_length(v_changed) > 0 then
    raise exception 'PRICE_CHANGED: price changed for %',
      (select string_agg(x ->> 'name', ', ') from jsonb_array_elements(v_changed) x) using detail = v_changed::text;
  end if;

  v_bill := public.check_discount(p ->> 'bill_discount_reason_id', p ->> 'bill_discount_type',
              nullif(p ->> 'bill_discount_value', '')::numeric, p ->> 'bill_discount_note', 'bill', p_cashier, p_enforce_permission);
  v_bill_disc := case when v_bill is null then 0 else public.calc_discount(v_subtotal, v_bill ->> 'type', (v_bill ->> 'value')::numeric) end;
  v_total := v_subtotal - v_bill_disc;

  if v_method = 'cash' then
    v_card := 0; v_cash := v_total;
    if v_cash_received is null then v_cash_received := v_total; end if;
    if v_cash_received < v_cash then raise exception 'INSUFFICIENT_PAYMENT: cash received (Rs %) is less than the total (Rs %)', v_cash_received, v_total; end if;
    v_change := v_cash_received - v_cash;
  elsif v_method = 'card' then
    v_card := v_total; v_cash := 0; v_cash_received := null;
  else
    if v_card <= 0 or v_card >= v_total then
      raise exception 'INSUFFICIENT_PAYMENT: card amount for a split payment must be between Rs 1 and Rs %', greatest(v_total - 1, 0);
    end if;
    v_cash := v_total - v_card;
    if v_cash_received is null then v_cash_received := v_cash; end if;
    if v_cash_received < v_cash then raise exception 'INSUFFICIENT_PAYMENT: cash received (Rs %) is less than the cash part (Rs %)', v_cash_received, v_cash; end if;
    v_change := v_cash_received - v_cash;
  end if;

  update public.events set last_invoice_no = last_invoice_no + 1 where id = v_event returning last_invoice_no into v_invoice;

  insert into public.sales (
    id, event_id, invoice_no, temp_no, device_id, created_at, client_created_at, client_tz,
    cashier_id, cashier_name, subtotal, line_discount_total,
    bill_discount_type, bill_discount_value, bill_discount_amount,
    bill_discount_reason_id, bill_discount_reason_name, bill_discount_note, total,
    payment_method, cash_amount, card_amount, cash_received, change_due, card_ref, items_count, synced_from_offline
  ) values (
    v_id, v_event, v_invoice, nullif(p ->> 'temp_no', ''), nullif(p ->> 'device_id', ''), p_created_at,
    v_client_at, nullif(p ->> 'client_tz', ''),
    p_cashier, v_cashier_name, v_subtotal + v_line_disc, v_line_disc,
    case when v_bill_disc > 0 then (v_bill ->> 'type')::public.discount_type end,
    case when v_bill_disc > 0 then (v_bill ->> 'value')::numeric end, v_bill_disc,
    case when v_bill_disc > 0 then (v_bill ->> 'reason_id')::uuid end,
    case when v_bill_disc > 0 then v_bill ->> 'reason_name' end,
    case when v_bill_disc > 0 then v_bill ->> 'note' end, v_total,
    v_method::public.payment_method, v_cash, v_card, v_cash_received, v_change,
    nullif(trim(p ->> 'card_ref'), ''), v_items_count, v_offline
  );

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.sale_items (sale_id, product_id, name, sku, category, unit_price, qty,
                                   discount_type, discount_value, discount_amount, line_total,
                                   discount_reason_id, discount_reason_name, discount_note)
    values (v_id, (v_line ->> 'product_id')::uuid, v_line ->> 'name', v_line ->> 'sku', v_line ->> 'category',
            (v_line ->> 'unit_price')::bigint, (v_line ->> 'qty')::int,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'discount_type')::public.discount_type end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'discount_value')::numeric end,
            (v_line ->> 'discount_amount')::bigint, (v_line ->> 'line_total')::bigint,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'reason_id')::uuid end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then v_line ->> 'reason_name' end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then v_line ->> 'note' end);
  end loop;

  for r in select product_id, qty from jsonb_to_recordset(v_req) as t(product_id uuid, qty int) loop
    update public.products set stock_qty = stock_qty - r.qty where id = r.product_id returning stock_qty into v_qty;
    insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, sale_id, user_id, created_at)
    values (v_event, r.product_id, -r.qty, v_qty, 'sale', 'Invoice #' || v_invoice, v_id, p_cashier, p_created_at);
  end loop;

  return public.sale_json(v_id);
end $$;

-- the app's entry point (unchanged behaviour, permission always enforced)
create or replace function public.create_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'NOT_AUTHORIZED: please log in again' using errcode = '42501'; end if;
  return public.process_sale(p, auth.uid(), now(), true);
end $$;

-- discounts by reason, for reports
create or replace function public.discount_report(p_from date, p_to date, p_tz text, p_event uuid default null)
returns table (reason text, level text, cashier text, invoice_no bigint, sold_at timestamptz, item text, amount bigint, note text)
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id());
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  select coalesce(i.discount_reason_name, '(no reason)'), 'item'::text, s.cashier_name, s.invoice_no, public.sale_time(s), i.name, i.discount_amount, i.discount_note
    from public.sale_items i join public.sales s on s.id = i.sale_id
   where s.event_id = v_event and s.status = 'completed' and i.discount_amount > 0
     and public.sale_time(s) >= (p_from::timestamp at time zone p_tz) and public.sale_time(s) < ((p_to + 1)::timestamp at time zone p_tz)
  union all
  select coalesce(s.bill_discount_reason_name, '(no reason)'), 'bill'::text, s.cashier_name, s.invoice_no, public.sale_time(s), null, s.bill_discount_amount, s.bill_discount_note
    from public.sales s
   where s.event_id = v_event and s.status = 'completed' and s.bill_discount_amount > 0
     and public.sale_time(s) >= (p_from::timestamp at time zone p_tz) and public.sale_time(s) < ((p_to + 1)::timestamp at time zone p_tz)
  order by 5;
end $$;

revoke execute on function public.check_discount(text, text, numeric, text, text, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.process_sale(jsonb, uuid, timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.discount_report(date, date, text, uuid) from public, anon;
grant execute on function public.discount_report(date, date, text, uuid) to authenticated;
