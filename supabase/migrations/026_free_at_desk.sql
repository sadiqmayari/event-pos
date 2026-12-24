-- =====================================================================
-- Event POS - 026: a cash invoice can be made free at the collect-cash desk
--
-- A 100% discount (FOC) on a cash-only invoice was refused by the rule that
-- protects the part already paid by card or QR. Now such an invoice becomes
-- Rs 0, keeps its number and has nothing to hand in. The rule stays for
-- cash + card and QR + cash. Run after 025. Safe to run again.
-- =====================================================================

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
  if v.cash_amount <= 0 then raise exception 'NOT_CASH: invoice #% has no cash part', v.invoice_no; end if;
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
      v_d := public.desk_discount(x, 'line');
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
    v_bill := public.desk_discount(p_bill, 'bill');
  end if;
  v_bill_disc := case when v_bill is null then 0 else public.calc_discount(v_sub - v_line_disc, v_bill ->> 'type', (v_bill ->> 'value')::numeric) end;
  v_total := v_sub - v_line_disc - v_bill_disc;

  -- the card or QR part stays as paid; the cash part takes the change
  v_cash := v_total - v.card_amount - v.qr_amount;
  -- a cash-only invoice may become free (FOC); a card or QR part can't be given back here
  if v_cash < 0 or (v_cash = 0 and v.card_amount + v.qr_amount > 0) then
    raise exception 'BELOW_CARD_PART: the new total (Rs %) is not more than the part already paid by % (Rs %); void the sale and sell again',
      v_total, case when v.qr_amount > 0 then 'QR' else 'card' end, v.card_amount + v.qr_amount;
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
    change_due = case when v_cash = 0 then 0 when cash_received is not null then greatest(cash_received - v_cash, 0) else change_due end,
    cash_received = case when v_cash = 0 then 0 else cash_received end,
    original_total = coalesce(original_total, v.total),
    adjusted_at = now(), adjusted_by_name = v_name
   where id = p_sale_id;

  perform public.write_audit('sale.adjust', 'sale', p_sale_id::text, jsonb_build_object(
    'invoice_no', v.invoice_no, 'cashier', v.cashier_name, 'total_before', v.total, 'total_after', v_total,
    'before', v_before, 'after', public.sale_json(p_sale_id)));
  return public.sale_json(p_sale_id);
end $$;
