-- =========================================================
-- Event POS — 014: "Collect cash" desk
--   * cashiers take cash at sale time and hand it in at the main table;
--     the desk marks each invoice's cash as received
--   * only the cash part waits (card-only invoices never do)
--   * users with profiles.can_collect (and admins) run the desk
--   * the desk may add / change / remove discounts on an invoice that is
--     still waiting; the cashier then hands in the lower amount
-- =========================================================

alter table public.profiles add column can_collect boolean not null default false;
grant update (can_collect) on public.profiles to authenticated;   -- RLS: admins only

alter table public.sales
  add column cash_received_at timestamptz,
  add column cash_received_by uuid references public.profiles (id),
  add column cash_received_by_name text,
  add column adjusted_at timestamptz,
  add column adjusted_by_name text,
  add column original_total bigint;

create index sales_handover_idx on public.sales (event_id, cashier_id) where cash_received_at is null and cash_amount > 0;

create or replace function public.is_collector() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and (role = 'admin' or can_collect));
$$;

-- ---------- the desk's board ----------
create or replace function public.handover_board() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid;
begin
  if not public.is_collector() then raise exception 'NOT_AUTHORIZED: you are not allowed to collect cash' using errcode = '42501'; end if;
  v_event := public.current_event_id();
  if v_event is null then return jsonb_build_object('pending', '[]'::jsonb, 'received', '[]'::jsonb, 'voided_after', '[]'::jsonb); end if;
  return jsonb_build_object(
    'pending', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'invoice_no', s.invoice_no, 'temp_no', s.temp_no, 'cashier_id', s.cashier_id, 'cashier_name', s.cashier_name,
        'created_at', coalesce(s.client_created_at, s.created_at), 'total', s.total, 'cash_amount', s.cash_amount,
        'card_amount', s.card_amount, 'payment_method', s.payment_method, 'items_count', s.items_count,
        'adjusted', s.adjusted_at is not null,
        'bundle', (select string_agg(distinct i.bundle_name, ', ') from public.sale_items i where i.sale_id = s.id and i.bundle_name is not null))
        order by s.cashier_name, s.invoice_no)
        from public.sales s
       where s.event_id = v_event and s.status = 'completed' and s.cash_amount > 0 and s.cash_received_at is null), '[]'::jsonb),
    'received', coalesce((
      select jsonb_agg(x order by x ->> 'received_at' desc) from (
        select jsonb_build_object(
          'id', s.id, 'invoice_no', s.invoice_no, 'cashier_id', s.cashier_id, 'cashier_name', s.cashier_name,
          'created_at', coalesce(s.client_created_at, s.created_at), 'cash_amount', s.cash_amount, 'total', s.total,
          'received_at', s.cash_received_at, 'received_by_name', s.cash_received_by_name, 'adjusted', s.adjusted_at is not null) as x
          from public.sales s
         where s.event_id = v_event and s.status = 'completed' and s.cash_received_at is not null
         order by s.cash_received_at desc limit 200) t), '[]'::jsonb),
    'voided_after', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'invoice_no', s.invoice_no, 'cashier_name', s.cashier_name, 'cash_amount', s.cash_amount,
        'received_at', s.cash_received_at, 'voided_at', s.voided_at, 'void_reason', s.void_reason) order by s.voided_at desc)
        from public.sales s
       where s.event_id = v_event and s.status = 'voided' and s.cash_received_at is not null), '[]'::jsonb)
  );
end $$;

-- one invoice with its lines, for the desk's discount editor / reprint
create or replace function public.handover_sale(p_sale_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_collector() then raise exception 'NOT_AUTHORIZED: you are not allowed to collect cash' using errcode = '42501'; end if;
  if not exists (select 1 from public.sales where id = p_sale_id and event_id = public.current_event_id()) then
    raise exception 'SALE_NOT_FOUND: invoice not found in the open event';
  end if;
  return public.sale_json(p_sale_id);
end $$;

-- ---------- mark / unmark ----------
create or replace function public.mark_cash_received(p_sale_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_name text; v_count int := 0; v_amount bigint := 0; r record;
begin
  if not public.is_collector() then raise exception 'NOT_AUTHORIZED: you are not allowed to collect cash' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  select full_name into v_name from public.profiles where id = auth.uid();
  for r in select id, invoice_no, cashier_name, cash_amount from public.sales
            where id = any(coalesce(p_sale_ids, '{}')) and event_id = v_event and status = 'completed'
              and cash_amount > 0 and cash_received_at is null
            order by id for update loop
    update public.sales set cash_received_at = now(), cash_received_by = auth.uid(), cash_received_by_name = v_name where id = r.id;
    v_count := v_count + 1; v_amount := v_amount + r.cash_amount;
    perform public.write_audit('cash.handover', 'sale', r.id::text,
      jsonb_build_object('invoice_no', r.invoice_no, 'cashier', r.cashier_name, 'amount', r.cash_amount));
  end loop;
  return jsonb_build_object('count', v_count, 'amount', v_amount);
end $$;

create or replace function public.unmark_cash_received(p_sale_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.sales;
begin
  if not public.is_collector() then raise exception 'NOT_AUTHORIZED: you are not allowed to collect cash' using errcode = '42501'; end if;
  if coalesce(length(trim(p_reason)), 0) < 2 then raise exception 'REASON_REQUIRED: say why the cash is being un-marked'; end if;
  select * into v from public.sales where id = p_sale_id for update;
  if v.id is null or v.event_id is distinct from public.require_open_event() then raise exception 'SALE_NOT_FOUND: invoice not found in the open event'; end if;
  if v.cash_received_at is null then return public.sale_json(p_sale_id); end if;
  update public.sales set cash_received_at = null, cash_received_by = null, cash_received_by_name = null where id = p_sale_id;
  perform public.write_audit('cash.handover_undo', 'sale', p_sale_id::text,
    jsonb_build_object('invoice_no', v.invoice_no, 'cashier', v.cashier_name, 'amount', v.cash_amount,
                       'was_received_by', v.cash_received_by_name, 'reason', trim(p_reason)));
  return public.sale_json(p_sale_id);
end $$;

-- ---------- desk discounts on a waiting invoice ----------
-- p_lines: [{sale_item_id, reason_id, type, value, note} | {sale_item_id, clear: true}]  (lines not listed keep their discount)
-- p_bill : null = keep · {clear: true} = remove · {reason_id, type, value, note} = set
create or replace function public.adjust_sale_discounts(p_sale_id uuid, p_lines jsonb default '[]'::jsonb, p_bill jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.sales; v_name text; x jsonb; it public.sale_items; v_d jsonb; v_disc bigint; v_gross bigint;
  v_sub bigint := 0; v_line_disc bigint := 0; v_bill jsonb; v_bill_disc bigint; v_total bigint; v_cash bigint;
  v_before jsonb;
begin
  if not public.is_collector() then raise exception 'NOT_AUTHORIZED: you are not allowed to change invoices' using errcode = '42501'; end if;
  select * into v from public.sales where id = p_sale_id for update;
  if v.id is null then raise exception 'SALE_NOT_FOUND: invoice not found'; end if;
  if v.event_id is distinct from public.current_event_id() then raise exception 'EVENT_CLOSED: invoices of a closed event cannot change'; end if;
  if v.status <> 'completed' then raise exception 'ALREADY_VOIDED: invoice #% is voided', v.invoice_no; end if;
  if v.cash_received_at is not null then
    raise exception 'ALREADY_RECEIVED: the cash for invoice #% is already received; undo that first', v.invoice_no;
  end if;
  if v.cash_amount <= 0 then raise exception 'NOT_CASH: invoice #% was paid by card only', v.invoice_no; end if;
  if jsonb_typeof(coalesce(p_lines, '[]'::jsonb)) <> 'array' then raise exception 'INVALID_INPUT: lines must be a list'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  v_before := public.sale_json(p_sale_id);

  -- line discounts
  for x in select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    begin
      select * into it from public.sale_items where id = (x ->> 'sale_item_id')::bigint and sale_id = p_sale_id;
    exception when others then
      raise exception 'INVALID_INPUT: bad invoice line';
    end;
    if it.id is null then raise exception 'INVALID_INPUT: line is not part of this invoice'; end if;
    if it.bundle_line_id is not null then raise exception 'BUNDLE_LINE: items of a bundle already carry the bundle price'; end if;
    v_gross := it.unit_price * it.qty;
    if coalesce((x ->> 'clear')::boolean, false) then
      v_d := null;
    else
      v_d := public.check_discount(x ->> 'reason_id', x ->> 'type', nullif(x ->> 'value', '')::numeric, x ->> 'note', 'line', auth.uid(), false);
    end if;
    v_disc := case when v_d is null then 0 else public.calc_discount(v_gross, v_d ->> 'type', (v_d ->> 'value')::numeric) end;
    update public.sale_items set
      discount_type = case when v_disc > 0 then (v_d ->> 'type')::public.discount_type end,
      discount_value = case when v_disc > 0 then (v_d ->> 'value')::numeric end,
      discount_amount = v_disc, line_total = v_gross - v_disc,
      discount_reason_id = case when v_disc > 0 then (v_d ->> 'reason_id')::uuid end,
      discount_reason_name = case when v_disc > 0 then v_d ->> 'reason_name' end,
      discount_note = case when v_disc > 0 then v_d ->> 'note' end
     where id = it.id;
  end loop;

  select coalesce(sum(unit_price * qty), 0), coalesce(sum(discount_amount), 0) into v_sub, v_line_disc
    from public.sale_items where sale_id = p_sale_id;

  -- bill discount
  if p_bill is null then
    v_bill := case when v.bill_discount_amount > 0 then jsonb_build_object(
      'type', v.bill_discount_type, 'value', v.bill_discount_value, 'reason_id', v.bill_discount_reason_id,
      'reason_name', v.bill_discount_reason_name, 'note', v.bill_discount_note) end;
  elsif coalesce((p_bill ->> 'clear')::boolean, false) then
    v_bill := null;
  else
    v_bill := public.check_discount(p_bill ->> 'reason_id', p_bill ->> 'type', nullif(p_bill ->> 'value', '')::numeric, p_bill ->> 'note', 'bill', auth.uid(), false);
  end if;
  v_bill_disc := case when v_bill is null then 0 else public.calc_discount(v_sub - v_line_disc, v_bill ->> 'type', (v_bill ->> 'value')::numeric) end;
  v_total := v_sub - v_line_disc - v_bill_disc;

  -- the card part stays as charged; the cash part takes the change
  v_cash := v_total - v.card_amount;
  if v_cash <= 0 then
    raise exception 'BELOW_CARD_PART: the new total (Rs %) is not more than the card payment (Rs %); void the sale and sell again', v_total, v.card_amount;
  end if;

  update public.sales set
    subtotal = v_sub, line_discount_total = v_line_disc,
    bill_discount_type = case when v_bill_disc > 0 then (v_bill ->> 'type')::public.discount_type end,
    bill_discount_value = case when v_bill_disc > 0 then (v_bill ->> 'value')::numeric end,
    bill_discount_amount = v_bill_disc,
    bill_discount_reason_id = case when v_bill_disc > 0 then (v_bill ->> 'reason_id')::uuid end,
    bill_discount_reason_name = case when v_bill_disc > 0 then v_bill ->> 'reason_name' end,
    bill_discount_note = case when v_bill_disc > 0 then v_bill ->> 'note' end,
    total = v_total, cash_amount = v_cash,
    change_due = case when cash_received is not null then greatest(cash_received - v_cash, 0) else change_due end,
    original_total = coalesce(original_total, v.total),
    adjusted_at = now(), adjusted_by_name = v_name
   where id = p_sale_id;

  perform public.write_audit('sale.adjust', 'sale', p_sale_id::text, jsonb_build_object(
    'invoice_no', v.invoice_no, 'cashier', v.cashier_name, 'total_before', v.total, 'total_after', v_total,
    'before', v_before, 'after', public.sale_json(p_sale_id)));
  return public.sale_json(p_sale_id);
end $$;

revoke execute on function public.is_collector() from public, anon;
revoke execute on function public.handover_board() from public, anon;
revoke execute on function public.handover_sale(uuid) from public, anon;
revoke execute on function public.mark_cash_received(uuid[]) from public, anon;
revoke execute on function public.unmark_cash_received(uuid, text) from public, anon;
revoke execute on function public.adjust_sale_discounts(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.is_collector(), public.handover_board(), public.handover_sale(uuid),
  public.mark_cash_received(uuid[]), public.unmark_cash_received(uuid, text),
  public.adjust_sale_discounts(uuid, jsonb, jsonb) to authenticated;
