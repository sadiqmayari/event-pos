-- =====================================================================
-- Event POS - 023: customer returns
--
-- A return is its own record (R-1, R-2 ... per event) linked to the invoice
-- it came from. The invoice's items, total and payment never change; it only
-- carries a marker (returns_count, returned_total).
--   * admins only, for invoices of the open event
--   * never more units than were sold; bundles only as a whole
--   * the refund is what the customer paid, after item and bill discounts;
--     returning everything (in one or more returns) refunds exactly the total
--   * back to stock: +stock. Damaged: recorded as damaged, not sellable
--   * cash refunds come out of the main table's cash (expected_cash), not
--     out of what the cashier hands in
--   * an invoice with a return can't be voided or get another discount
-- Run after 022. Safe to run again.
-- =====================================================================

alter type public.stock_movement_type add value if not exists 'return';

alter table public.events add column if not exists last_return_no bigint not null default 0;
alter table public.sales add column if not exists returns_count int not null default 0;
alter table public.sales add column if not exists returned_total bigint not null default 0 check (returned_total >= 0);

create table if not exists public.sale_returns (
  id               uuid primary key,              -- generated on the device: a retry never refunds twice
  event_id         uuid not null references public.events (id),
  return_no        bigint not null,
  sale_id          uuid not null references public.sales (id) on delete cascade,
  invoice_no       bigint not null,
  total            bigint not null check (total >= 0),
  refund_method    text not null check (refund_method in ('cash', 'bank')),
  refund_ref       text,
  reason           text not null,
  items_count      int not null check (items_count > 0),
  created_by       uuid references public.profiles (id),
  created_by_name  text,
  created_at       timestamptz not null default now(),
  unique (event_id, return_no)
);
create index if not exists sale_returns_sale_idx on public.sale_returns (sale_id);

create table if not exists public.sale_return_items (
  id              bigint generated always as identity primary key,
  return_id       uuid not null references public.sale_returns (id) on delete cascade,
  sale_item_id    bigint not null references public.sale_items (id) on delete cascade,
  product_id      uuid not null references public.products (id) on delete restrict,
  name            text not null,
  qty             int not null check (qty > 0),
  amount          bigint not null check (amount >= 0),
  damaged         boolean not null default false,
  bundle_line_id  uuid,
  bundle_name     text,
  bundle_qty      int
);
create index if not exists sale_return_items_return_idx on public.sale_return_items (return_id);
create index if not exists sale_return_items_item_idx on public.sale_return_items (sale_item_id);

-- read: admins all, a cashier the returns of their own invoices. Write: only create_return.
alter table public.sale_returns enable row level security;
alter table public.sale_return_items enable row level security;
revoke all on public.sale_returns, public.sale_return_items from anon, authenticated;
grant select on public.sale_returns, public.sale_return_items to authenticated;
drop policy if exists sale_returns_select on public.sale_returns;
create policy sale_returns_select on public.sale_returns for select to authenticated
  using ((select public.is_admin()) or ((select public.is_staff()) and exists (
    select 1 from public.sales s where s.id = sale_id and s.cashier_id = (select auth.uid()))));
drop policy if exists sale_return_items_select on public.sale_return_items;
create policy sale_return_items_select on public.sale_return_items for select to authenticated
  using (exists (select 1 from public.sale_returns r where r.id = return_id));  -- visible when its return is

-- print stations can print a return slip
alter table public.print_jobs add column if not exists return_id uuid references public.sale_returns (id) on delete cascade;
grant insert (return_id) on public.print_jobs to authenticated;

-- ---------- an invoice with a return is locked ----------
create or replace function public.sales_return_lock() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.returns_count > 0 and (new.status is distinct from old.status or new.adjusted_at is distinct from old.adjusted_at
                                or new.total is distinct from old.total) then
    raise exception 'HAS_RETURN: invoice #% has a return, so it cannot be voided or changed. Create another return instead.', old.invoice_no;
  end if;
  return new;
end $$;
drop trigger if exists sales_return_lock on public.sales;
create trigger sales_return_lock before update on public.sales
  for each row execute function public.sales_return_lock();
revoke execute on function public.sales_return_lock() from public, anon, authenticated;

create or replace function public.return_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(r) || jsonb_build_object(
    'event_name', (select e.name from public.events e where e.id = r.event_id),
    'items', (select jsonb_agg(to_jsonb(i) order by i.id) from public.sale_return_items i where i.return_id = r.id))
    from public.sale_returns r where r.id = p_id;
$$;
revoke execute on function public.return_json(uuid) from public, anon, authenticated;

-- ---------- create_return ----------
-- p: { id, sale_id, refund_method: 'cash'|'bank', refund_ref?, reason, expected_total?,
--      items: [ {sale_item_id, qty, damaged} | {bundle_line_id, qty, damaged} ] }
create or replace function public.create_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid; v_sale uuid; v public.sales; v_event uuid; v_name text; v_reason text; v_method text;
  x jsonb; it public.sale_items; v_line uuid; v_qty int; v_units int; v_left int; v_damaged boolean; v_found boolean;
  v_sub bigint; v_value numeric; v_before bigint; v_upto bigint; v_total bigint := 0; v_count int := 0;
  v_no bigint; v_stock int; r record;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can create a return' using errcode = '42501'; end if;
  begin
    v_id := (p ->> 'id')::uuid; v_sale := (p ->> 'sale_id')::uuid;
  exception when others then raise exception 'INVALID_INPUT: bad return or invoice id';
  end;
  if v_id is null or v_sale is null then raise exception 'INVALID_INPUT: return id and invoice are required'; end if;
  v_method := p ->> 'refund_method';
  if v_method is null or v_method not in ('cash', 'bank') then raise exception 'INVALID_INPUT: choose cash or bank transfer for the refund'; end if;
  v_reason := nullif(left(trim(coalesce(p ->> 'reason', '')), 200), '');
  if v_reason is null then raise exception 'REASON_REQUIRED: please give a reason for the return'; end if;
  if p -> 'items' is null or jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') = 0 then
    raise exception 'INVALID_INPUT: choose at least one item to return';
  end if;

  -- lock order: event, invoice, products (same as sales and closing)
  v_event := public.require_open_event();
  perform 1 from public.events where id = v_event and status = 'open' for update;
  if not found then raise exception 'EVENT_CLOSED: the event was just closed'; end if;
  if exists (select 1 from public.sale_returns where id = v_id) then
    if not exists (select 1 from public.sale_returns where id = v_id and sale_id = v_sale) then raise exception 'INVALID_INPUT: this return id is already used'; end if;
    return public.return_json(v_id);
  end if;
  select * into v from public.sales where id = v_sale for update;
  if v.id is null then raise exception 'SALE_NOT_FOUND: invoice not found'; end if;
  if v.event_id <> v_event then raise exception 'EVENT_CLOSED: only invoices of the open event can be returned'; end if;
  if v.status <> 'completed' then raise exception 'ALREADY_VOIDED: invoice #% is voided', v.invoice_no; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  select coalesce(sum(line_total), 0) into v_sub from public.sale_items where sale_id = v_sale;

  update public.events set last_return_no = last_return_no + 1 where id = v_event returning last_return_no into v_no;
  insert into public.sale_returns (id, event_id, return_no, sale_id, invoice_no, total, refund_method, refund_ref, reason, items_count, created_by, created_by_name)
  values (v_id, v_event, v_no, v_sale, v.invoice_no, 0, v_method,
          case when v_method = 'bank' then nullif(left(trim(coalesce(p ->> 'refund_ref', '')), 60), '') end, v_reason, 1, auth.uid(), v_name);
  v_before := v.returned_total;

  for x in select value from jsonb_array_elements(p -> 'items') loop
    begin
      v_qty := (x ->> 'qty')::int; v_line := nullif(x ->> 'bundle_line_id', '')::uuid; v_damaged := coalesce((x ->> 'damaged')::boolean, false);
      perform (x ->> 'sale_item_id')::bigint;
    exception when others then raise exception 'INVALID_INPUT: bad return line';
    end;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_INPUT: quantity must be at least 1'; end if;
    v_found := false;
    for it in select * from public.sale_items i where i.sale_id = v_sale
               and case when v_line is not null then i.bundle_line_id = v_line else i.id = (x ->> 'sale_item_id')::bigint end order by i.id loop
      v_found := true;
      if v_line is null and it.bundle_line_id is not null then
        raise exception 'BUNDLE_LINE: "%" was sold in a bundle; return the whole bundle', it.name;
      end if;
      -- a bundle's items are always sold in whole multiples of the bundle quantity
      v_units := case when v_line is null then v_qty else it.qty / it.bundle_qty * v_qty end;
      select it.qty - coalesce(sum(qty), 0) into v_left from public.sale_return_items where sale_item_id = it.id;
      if v_units > v_left then
        raise exception 'TOO_MANY: only % x "%" can still be returned from invoice #%',
          case when v_line is null then v_left else v_left / (it.qty / it.bundle_qty) end, coalesce(it.bundle_name, it.name), v.invoice_no;
      end if;
      insert into public.sale_return_items (return_id, sale_item_id, product_id, name, qty, amount, damaged, bundle_line_id, bundle_name, bundle_qty)
      values (v_id, it.id, it.product_id, it.name, v_units, 0, v_damaged, it.bundle_line_id, it.bundle_name, case when v_line is not null then v_qty end);
      -- value of everything returned so far, as a share of what was paid; this line's refund is the increase
      select coalesce(sum(i.line_total::numeric * q.qty / i.qty), 0) into v_value
        from public.sale_items i join (select sale_item_id, sum(qty) as qty from public.sale_return_items group by 1) q on q.sale_item_id = i.id
       where i.sale_id = v_sale;
      v_upto := case when v_sub = 0 then 0 else round(v.total * v_value / v_sub)::bigint end;
      update public.sale_return_items set amount = greatest(v_upto - v_before, 0) where id = (select max(id) from public.sale_return_items where return_id = v_id);
      v_total := v_total + greatest(v_upto - v_before, 0);
      v_before := greatest(v_upto, v_before);
      v_count := v_count + v_units;
    end loop;
    if not v_found then raise exception 'INVALID_INPUT: an item is not part of invoice #%', v.invoice_no; end if;
  end loop;

  if nullif(p ->> 'expected_total', '') is not null and (p ->> 'expected_total')::numeric <> v_total then
    raise exception 'REFUND_CHANGED: the refund is now Rs %, not Rs %. Open the invoice again and check.', v_total, p ->> 'expected_total';
  end if;

  perform 1 from public.products where id in (select product_id from public.sale_return_items where return_id = v_id) order by id for update;
  for r in select product_id, damaged, sum(qty)::int as qty from public.sale_return_items where return_id = v_id group by 1, 2 order by 1, 2 loop
    update public.products set stock_qty = stock_qty + r.qty where id = r.product_id returning stock_qty into v_stock;
    insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, sale_id, user_id)
    values (v_event, r.product_id, r.qty, v_stock, 'return', 'Return R-' || v_no || ' of invoice #' || v.invoice_no, v_sale, auth.uid());
    if r.damaged then  -- came back, but straight out again as damaged
      update public.products set stock_qty = stock_qty - r.qty where id = r.product_id returning stock_qty into v_stock;
      insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, sale_id, user_id, closing_category)
      values (v_event, r.product_id, -r.qty, v_stock, 'return', 'Return R-' || v_no || ': damaged', v_sale, auth.uid(), 'damaged');
    end if;
  end loop;

  update public.sale_returns set total = v_total, items_count = v_count where id = v_id;
  update public.sales set returns_count = returns_count + 1, returned_total = returned_total + v_total where id = v_sale;
  perform public.write_audit('sale.return', 'sale', v_sale::text, public.return_json(v_id));
  return public.return_json(v_id);
end $$;
revoke execute on function public.create_return(jsonb) from public, anon;
grant execute on function public.create_return(jsonb) to authenticated;

-- ---------- reports: + returns ----------
drop function if exists public.daily_summary(date, date, text, uuid);
create function public.daily_summary(p_from date, p_to date, p_tz text, p_event uuid default null)
returns table (day date, invoices int, items int, gross bigint, discounts bigint, total bigint,
               cash bigint, card bigint, voided_invoices int, voided_total bigint, qr bigint,
               returns int, returned_total bigint, refund_cash bigint, refund_bank bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id());
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  with d as (select generate_series(p_from, p_to, interval '1 day')::date as day),
  s as (
    select (public.sale_time(x) at time zone p_tz)::date as day, x.*
      from public.sales x
     where x.event_id = v_event
       and public.sale_time(x) >= (p_from::timestamp at time zone p_tz)
       and public.sale_time(x) <  ((p_to + 1)::timestamp at time zone p_tz)
  ),
  r as (
    select (y.created_at at time zone p_tz)::date as day, count(*)::int as n, sum(y.total)::bigint as total,
           coalesce(sum(y.total) filter (where y.refund_method = 'cash'), 0)::bigint as by_cash,
           coalesce(sum(y.total) filter (where y.refund_method = 'bank'), 0)::bigint as by_bank
      from public.sale_returns y where y.event_id = v_event group by 1
  )
  select d.day,
         count(s.id) filter (where s.status = 'completed')::int,
         coalesce(sum(s.items_count) filter (where s.status = 'completed'), 0)::int,
         coalesce(sum(s.subtotal) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.line_discount_total + s.bill_discount_amount) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.total) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.cash_amount) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.card_amount) filter (where s.status = 'completed'), 0)::bigint,
         count(s.id) filter (where s.status = 'voided')::int,
         coalesce(sum(s.total) filter (where s.status = 'voided'), 0)::bigint,
         coalesce(sum(s.qr_amount) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(max(r.n), 0), coalesce(max(r.total), 0), coalesce(max(r.by_cash), 0), coalesce(max(r.by_bank), 0)
    from d left join s on s.day = d.day left join r on r.day = d.day
   group by d.day order by d.day;
end $$;
revoke execute on function public.daily_summary(date, date, text, uuid) from public, anon;
grant execute on function public.daily_summary(date, date, text, uuid) to authenticated;

create or replace function public.expected_cash(p_day date, p_tz text, p_event uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id()); v_float bigint; v_cash bigint; v_n int; v_refunds bigint;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select opening_float into v_float from public.events where id = v_event;
  select coalesce(sum(cash_amount), 0), count(*) filter (where cash_amount > 0) into v_cash, v_n
    from public.sales s
   where s.status = 'completed' and s.event_id = v_event
     and public.sale_time(s) >= (p_day::timestamp at time zone p_tz)
     and public.sale_time(s) <  ((p_day + 1)::timestamp at time zone p_tz);
  -- cash refunds are paid from the main table
  select coalesce(sum(total), 0) into v_refunds from public.sale_returns r
   where r.event_id = v_event and r.refund_method = 'cash'
     and r.created_at >= (p_day::timestamp at time zone p_tz)
     and r.created_at <  ((p_day + 1)::timestamp at time zone p_tz);
  return jsonb_build_object('day', p_day, 'opening_float', coalesce(v_float, 0), 'cash_sales', v_cash,
                            'cash_invoices', v_n, 'cash_refunds', v_refunds,
                            'expected', coalesce(v_float, 0) + v_cash - v_refunds);
end $$;

-- sold = after customer returns; damaged includes damaged returns
create or replace function public.closing_stock_report(p_event uuid)
returns table (
  product_id uuid, name text, sku text, category text, price bigint,
  received int, sold int, trial int, damaged int, gift int, missing int, returned int, left_now int
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  select p.id, p.name, p.sku, p.category, p.price::bigint,
         coalesce(sum(m.delta) filter (where m.type in ('initial', 'import', 'adjustment') or (m.type = 'closing' and m.closing_category is null)), 0)::int,
         (-coalesce(sum(m.delta) filter (where m.type in ('sale', 'void') or (m.type = 'return' and m.closing_category is null)), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'trial'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'damaged'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'gift'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'missing'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'returned'), 0))::int,
         p.stock_qty
    from public.products p
    left join public.stock_movements m on m.product_id = p.id
   where p.event_id = p_event
   group by p.id
   order by p.category, p.name;
end $$;

create or replace function public.close_event(p_id uuid) returns public.events
language plpgsql security definer set search_path = '' as $$
declare v public.events; v_summary jsonb; v_closing jsonb;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can close an event' using errcode = '42501'; end if;
  select * into v from public.events where id = p_id for update;  -- waits for sales in progress
  if v.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v.status = 'closed' then raise exception 'EVENT_CLOSED: this event is already closed'; end if;
  if exists (select 1 from public.products where event_id = p_id and stock_qty <> 0) then
    raise exception 'STOCK_NOT_SETTLED: do the closing stock count first (% units still in stock)',
      (select sum(stock_qty) from public.products where event_id = p_id);
  end if;

  select jsonb_build_object(
    'trial',    -coalesce(sum(delta) filter (where closing_category = 'trial'), 0),
    'damaged',  -coalesce(sum(delta) filter (where closing_category = 'damaged'), 0),
    'gift',     -coalesce(sum(delta) filter (where closing_category = 'gift'), 0),
    'missing',  -coalesce(sum(delta) filter (where closing_category = 'missing'), 0),
    'returned', -coalesce(sum(delta) filter (where closing_category = 'returned'), 0))
    into v_closing
    from public.stock_movements where event_id = p_id and closing_category is not null;

  select jsonb_build_object(
    'invoices', count(*) filter (where status = 'completed'),
    'total', coalesce(sum(total) filter (where status = 'completed'), 0),
    'cash', coalesce(sum(cash_amount) filter (where status = 'completed'), 0),
    'card', coalesce(sum(card_amount) filter (where status = 'completed'), 0),
    'qr', coalesce(sum(qr_amount) filter (where status = 'completed'), 0),
    'items', coalesce(sum(items_count) filter (where status = 'completed'), 0),
    'voided_invoices', count(*) filter (where status = 'voided'),
    'returns', (select count(*) from public.sale_returns r where r.event_id = p_id),
    'returned_total', (select coalesce(sum(r.total), 0) from public.sale_returns r where r.event_id = p_id),
    'stock_units_left', 0,
    'closing_stock', v_closing,
    'checks', public.close_event_checks(p_id))
    into v_summary
    from public.sales where event_id = p_id;

  update public.events
     set status = 'closed', closed_at = now(), closed_by = auth.uid(),
         closed_by_name = (select full_name from public.profiles where id = auth.uid()), close_summary = v_summary
   where id = p_id returning * into v;
  perform public.write_audit('event.close', 'event', p_id::text, v_summary || jsonb_build_object('name', v.name));
  return v;
end $$;
