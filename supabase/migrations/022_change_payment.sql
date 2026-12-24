-- =====================================================================
-- Event POS - 022: an admin can correct how an invoice was paid
--
-- For sales saved with the wrong payment type in a rush (e.g. Cash
-- instead of QR). Total, items and stock never change. Cash hand-in:
--   * no cash part any more      -> leaves the collect-cash desk
--   * more cash than was handed in -> waits at the desk again
--     (sales made by an admin count as collected, as in 015)
-- Every change is written to the audit log. Run after 021. Safe to re-run.
-- =====================================================================

create or replace function public.change_sale_payment(p_sale_id uuid, p_method text, p_part bigint default null, p_ref text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.sales; v_cash bigint := 0; v_card bigint := 0; v_qr bigint := 0; v_ref text; v_keep boolean; v_own boolean;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can change how an invoice was paid' using errcode = '42501'; end if;
  select * into v from public.sales where id = p_sale_id for update;
  if v.id is null then raise exception 'SALE_NOT_FOUND: invoice not found'; end if;
  if v.event_id is distinct from public.current_event_id() then raise exception 'EVENT_CLOSED: invoices of a closed event cannot change'; end if;
  if v.status <> 'completed' then raise exception 'ALREADY_VOIDED: invoice #% is voided', v.invoice_no; end if;
  if p_method is null or p_method not in ('cash', 'card', 'qr', 'split', 'qr_cash') then
    raise exception 'INVALID_INPUT: payment method must be cash, card, QR, cash + card or QR + cash';
  end if;

  if p_method in ('split', 'qr_cash') then
    if p_part is null or p_part <= 0 or p_part >= v.total then
      raise exception 'INSUFFICIENT_PAYMENT: the % part must be between Rs 1 and Rs %', case when p_method = 'split' then 'card' else 'QR' end, greatest(v.total - 1, 0);
    end if;
    if p_method = 'split' then v_card := p_part; else v_qr := p_part; end if;
    v_cash := v.total - p_part;
  elsif p_method = 'cash' then v_cash := v.total;
  elsif p_method = 'card' then v_card := v.total;
  else v_qr := v.total;
  end if;
  if p_method = v.payment_method::text and v_card = v.card_amount and v_qr = v.qr_amount then
    raise exception 'NO_CHANGE: invoice #% is already saved like this', v.invoice_no;
  end if;
  v_ref := case when p_method = 'cash' then null else nullif(left(trim(coalesce(p_ref, '')), 30), '') end;

  v_own := exists (select 1 from public.profiles where id = v.cashier_id and role = 'admin');
  v_keep := v_cash > 0 and v.cash_received_at is not null and v_cash <= v.cash_amount;
  update public.sales set
    payment_method = p_method::public.payment_method, cash_amount = v_cash, card_amount = v_card, qr_amount = v_qr, card_ref = v_ref,
    cash_received = case when v_cash > 0 then v_cash end, change_due = 0,
    cash_received_at = case when v_keep then v.cash_received_at when v_own and v_cash > 0 then now() end,
    cash_received_by = case when v_keep then v.cash_received_by when v_own and v_cash > 0 then v.cashier_id end,
    cash_received_by_name = case when v_keep then v.cash_received_by_name when v_own and v_cash > 0 then v.cashier_name end
   where id = p_sale_id;

  perform public.write_audit('sale.payment_changed', 'sale', p_sale_id::text, jsonb_build_object(
    'invoice_no', v.invoice_no, 'cashier', v.cashier_name, 'total', v.total,
    'from', jsonb_build_object('method', v.payment_method, 'cash', v.cash_amount, 'card', v.card_amount, 'qr', v.qr_amount, 'ref', v.card_ref,
                               'cash_received_at', v.cash_received_at, 'cash_received_by', v.cash_received_by_name),
    'to', jsonb_build_object('method', p_method, 'cash', v_cash, 'card', v_card, 'qr', v_qr, 'ref', v_ref)));
  return public.sale_json(p_sale_id);
end $$;

revoke execute on function public.change_sale_payment(uuid, text, bigint, text) from public, anon;
grant execute on function public.change_sale_payment(uuid, text, bigint, text) to authenticated;
