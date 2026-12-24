-- =====================================================================
-- Event POS — wipe the OPEN event's sales and put the sold stock back.
-- ⚠ Run this only BEFORE the event starts, to clear test sales. It cannot be undone.
--   Products and staff are kept. The open event's invoice numbers restart at 1.
--   Closed (past) events are never touched.
-- =====================================================================

begin;

do $$
declare v_event uuid := public.current_event_id();
begin
  if v_event is null then raise exception 'No event is open — nothing to reset.'; end if;

  -- give back stock for completed (not voided) sales — voids and returns already restored theirs
  update public.products p
     set stock_qty = p.stock_qty + s.qty
    from (select i.product_id, sum(i.qty - coalesce((select sum(ri.qty) from public.sale_return_items ri
                                                      where ri.sale_item_id = i.id and not ri.damaged), 0)) as qty
            from public.sale_items i join public.sales sa on sa.id = i.sale_id
           where sa.status = 'completed' and sa.event_id = v_event
           group by i.product_id) s
   where p.id = s.product_id;

  delete from public.stock_movements where type in ('sale', 'void', 'return') and event_id = v_event;
  delete from public.sales where event_id = v_event;               -- sale_items, returns and print_jobs cascade
  delete from public.cash_counts where event_id = v_event;
  delete from public.cash_handovers where event_id = v_event;
  delete from public.cashier_cash_entries where event_id = v_event;
  update public.events set last_invoice_no = 0, last_return_no = 0 where id = v_event;

  insert into public.audit_log (action, entity, entity_id, details)
  values ('test_data.reset', 'event', v_event::text, jsonb_build_object('at', now()));
end $$;

commit;
