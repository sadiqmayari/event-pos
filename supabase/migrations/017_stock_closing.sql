-- =====================================================================
-- Event POS — 017: closing stock count
--
-- At the end of an event every product's leftover stock is accounted for:
--   trials · damaged / expired · gifts / FOC · missing  (typed by the admin)
--   returned = whatever is left after those (worked out automatically)
-- Each part is a 'closing' row in the stock ledger and stock ends at 0.
-- An event can only be closed once all of its stock is 0.
-- =====================================================================

alter type public.stock_movement_type add value if not exists 'closing';

alter table public.stock_movements
  add column if not exists closing_category text
  check (closing_category in ('trial', 'damaged', 'gift', 'missing', 'returned'));

-- p_rows: [{product_id, trial, damaged, gift, missing}] — products not listed are returned in full.
create or replace function public.settle_event_stock(p_event uuid, p_rows jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ev     public.events;
  r        record;
  v_row    jsonb;
  v_cat    text;
  v_n      int;
  v_left   int;
  v_tot    jsonb := '{"trial":0,"damaged":0,"gift":0,"missing":0,"returned":0,"products":0}'::jsonb;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can do the closing stock count' using errcode = '42501'; end if;
  select * into v_ev from public.events where id = p_event for update;
  if v_ev.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v_ev.status <> 'open' then raise exception 'EVENT_CLOSED: this event is already closed'; end if;
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' then raise exception 'INVALID_INPUT: rows must be a list'; end if;

  -- every listed product must belong to this event
  if exists (select 1 from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x
              left join public.products p on p.id = nullif(x ->> 'product_id', '')::uuid
             where p.id is null or p.event_id <> p_event) then
    raise exception 'PRODUCT_NOT_FOUND: a product in the count is not part of this event';
  end if;

  for r in select * from public.products where event_id = p_event and stock_qty <> 0 order by name, id for update loop
    if r.stock_qty < 0 then raise exception 'INVALID_INPUT: "%" has negative stock (%). Fix it with Adjust stock first', r.name, r.stock_qty; end if;
    select x into v_row from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x where (x ->> 'product_id')::uuid = r.id limit 1;
    v_left := r.stock_qty;

    foreach v_cat in array array['trial', 'damaged', 'gift', 'missing'] loop
      begin
        v_n := coalesce(nullif(v_row ->> v_cat, '')::numeric, 0);
        if v_n <> coalesce(nullif(v_row ->> v_cat, '')::numeric, 0) then raise exception 'x'; end if;
      exception when others then
        raise exception 'INVALID_INPUT: "%" — % must be a whole number', r.name, v_cat;
      end;
      if v_n < 0 then raise exception 'INVALID_INPUT: "%" — % cannot be negative', r.name, v_cat; end if;
      if v_n > v_left then
        raise exception 'INVALID_INPUT: "%" — trials, damaged, gifts and missing add up to more than the % in stock', r.name, r.stock_qty;
      end if;
      if v_n > 0 then
        v_left := v_left - v_n;
        insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id, closing_category)
        values (p_event, r.id, -v_n, v_left, 'closing',
                'Closing: ' || case v_cat when 'trial' then 'trials' when 'damaged' then 'damaged / expired'
                                          when 'gift' then 'gifts / FOC' else 'missing' end,
                auth.uid(), v_cat);
        v_tot := jsonb_set(v_tot, array[v_cat], to_jsonb((v_tot ->> v_cat)::int + v_n));
      end if;
    end loop;

    if v_left > 0 then
      insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id, closing_category)
      values (p_event, r.id, -v_left, 0, 'closing', 'Closing: returned', auth.uid(), 'returned');
      v_tot := jsonb_set(v_tot, '{returned}', to_jsonb((v_tot ->> 'returned')::int + v_left));
    end if;

    update public.products set stock_qty = 0 where id = r.id;
    v_tot := jsonb_set(v_tot, '{products}', to_jsonb((v_tot ->> 'products')::int + 1));
  end loop;

  perform public.write_audit('stock.closing', 'event', p_event::text, v_tot || jsonb_build_object('name', v_ev.name));
  return v_tot;
end $$;

-- One row per product: what came in, what sold, and where the rest went.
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
         coalesce(sum(m.delta) filter (where m.type in ('initial', 'import', 'adjustment')), 0)::int,
         (-coalesce(sum(m.delta) filter (where m.type in ('sale', 'void')), 0))::int,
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

-- checks shown before closing now include stock still to count
create or replace function public.close_event_checks(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cash jsonb; v_jobs int; v_sales int; v_total bigint; v_units int;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(x order by x ->> 'cashier'), '[]'::jsonb) into v_cash from (
    select jsonb_build_object('cashier', pr.full_name, 'outstanding',
             coalesce((select sum(amount) from public.cashier_cash_entries e where e.event_id = p_id and e.cashier_id = pr.id and e.type = 'float'), 0)
           + coalesce((select sum(cash_amount) from public.sales s where s.event_id = p_id and s.cashier_id = pr.id and s.status = 'completed'), 0)
           - coalesce((select sum(amount) from public.cashier_cash_entries e where e.event_id = p_id and e.cashier_id = pr.id and e.type = 'collection'), 0)) as x
      from public.profiles pr
  ) t where (x ->> 'outstanding')::bigint <> 0;
  select count(*) into v_jobs from public.print_jobs j join public.sales s on s.id = j.sale_id
   where s.event_id = p_id and j.status in ('queued', 'printing');
  select count(*), coalesce(sum(total), 0) into v_sales, v_total from public.sales where event_id = p_id and status = 'completed';
  select coalesce(sum(stock_qty), 0) into v_units from public.products where event_id = p_id;
  return jsonb_build_object('cash_outstanding', v_cash, 'print_jobs_pending', v_jobs, 'invoices', v_sales, 'total', v_total,
                            'stock_units_left', v_units);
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
    from public.stock_movements where event_id = p_id and type = 'closing';

  select jsonb_build_object(
    'invoices', count(*) filter (where status = 'completed'),
    'total', coalesce(sum(total) filter (where status = 'completed'), 0),
    'cash', coalesce(sum(cash_amount) filter (where status = 'completed'), 0),
    'card', coalesce(sum(card_amount) filter (where status = 'completed'), 0),
    'items', coalesce(sum(items_count) filter (where status = 'completed'), 0),
    'voided_invoices', count(*) filter (where status = 'voided'),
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

revoke execute on function public.settle_event_stock(uuid, jsonb) from public, anon;
grant execute on function public.settle_event_stock(uuid, jsonb) to authenticated;
revoke execute on function public.closing_stock_report(uuid) from public, anon;
grant execute on function public.closing_stock_report(uuid) to authenticated;
