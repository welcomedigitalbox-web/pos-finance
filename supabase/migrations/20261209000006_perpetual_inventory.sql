-- Stock becomes an asset, and selling it becomes a cost
--
-- Two gaps, found while tracing a sale through the ledger:
--
--   * nothing has ever posted to 5000 Cost of Goods Sold. The account was
--     seeded and left empty.
--   * every purchase order was expensed to 5100 Purchases the moment goods
--     were received, and 1300 Inventory never moved. The balance sheet shows
--     no stock, and gross profit for a month is only right by accident - buy
--     heavily in one month and sell in the next, and the first looks like a
--     loss and the second like pure margin.
--
-- Perpetual inventory instead, which is what the stock data already supports
-- now that every sale line carries a cost:
--
--   goods received   Dr 1300 Inventory      Cr 2000 Payable
--   goods sold       Dr 5000 COGS           Cr 1300 Inventory
--
-- 5100 Purchases is left in place for anything bought that is not stock, but
-- nothing posts to it automatically any more.
--
-- Idempotent: each COGS journal is keyed on its own source.

-- ---------------------------------------------------------------------
-- 1. A purchase capitalises into stock
-- ---------------------------------------------------------------------

create or replace function public.fin_post_purchase_order(p_po_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  po       record;
  v_items  jsonb;
  v_store  text;
  v_result uuid;
  v_stock  text;
begin
  perform set_config('fin.system', 'on', true);

  select o.*, s.name as supplier_name
    into po
    from public.purchase_orders o
    left join public.suppliers s on s.id = o.supplier_id
   where o.id = p_po_id;

  if not found or po.status not in ('received','partial') then
    perform set_config('fin.system', 'off', true);
    return null;
  end if;

  if exists (select 1 from public.fin_vouchers
              where source_type = 'pos_po' and source_id = po.id) then
    perform set_config('fin.system', 'off', true);
    return null;
  end if;

  select value into v_store from public.fin_settings where key = 'po_store';

  -- Goods go to stock, not straight to the P&L
  v_stock := coalesce((select value from public.fin_settings where key = 'inventory_account'), '1300');

  select jsonb_agg(jsonb_build_object(
           'description', coalesce(pr.name, 'Item'),
           'product_id', i.product_id,
           'qty', i.billed_qty,
           'unit_price', i.unit_cost,
           'account_code', v_stock))
    into v_items
  from (
    select poi.product_id, poi.unit_cost,
           case when coalesce(poi.received_qty, 0) > 0 then poi.received_qty else poi.qty end
             as billed_qty
    from public.purchase_order_items poi
    where poi.po_id = po.id
  ) i
  left join public.products pr on pr.id = i.product_id
  where i.billed_qty > 0;

  if v_items is null then
    perform set_config('fin.system', 'off', true);
    return null;
  end if;

  v_result := public.fin_save_voucher(jsonb_build_object(
    'kind', 'purchase',
    'voucher_date', po.order_date::text,
    'due_date', po.expected_date::text,
    'store_id', v_store,
    'party_type', 'supplier',
    'party_id', po.supplier_id,
    'party_name', coalesce(po.supplier_name, 'Unknown supplier'),
    'source_type', 'pos_po',
    'source_id', po.id,
    'note', 'PO ' || coalesce(po.po_number, ''),
    'items', v_items
  ));

  perform set_config('fin.system', 'off', true);
  return v_result;
end;
$$;

grant execute on function public.fin_post_purchase_order(uuid) to authenticated;

insert into public.fin_settings (key, value, label) values
  ('inventory_account', '1300', 'Stock on hand'),
  ('cogs_account',      '5000', 'Cost of what was sold')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 2. One cost journal, written once per source
-- ---------------------------------------------------------------------

create or replace function public.fin_post_cogs(
  p_source_type text,
  p_source_id   uuid,
  p_store_id    text,
  p_date        date,
  p_amount      numeric,
  p_memo        text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_journal uuid;
  v_cogs    uuid;
  v_stock   uuid;
begin
  if coalesce(p_amount, 0) <= 0 then
    return null;
  end if;

  if exists (select 1 from public.fin_journals
              where source_type = p_source_type and source_id = p_source_id) then
    return null;                      -- already costed
  end if;

  v_cogs  := public.fin_account_by_code(
               coalesce((select value from public.fin_settings where key = 'cogs_account'), '5000'));
  v_stock := public.fin_account_by_code(
               coalesce((select value from public.fin_settings where key = 'inventory_account'), '1300'));

  insert into public.fin_journals (
    journal_no, journal_date, journal_type, store_id, memo, source_type, source_id, created_by
  ) values (
    public.next_fin_no('journal', p_store_id),
    coalesce(p_date, current_date), 'journal', p_store_id, p_memo,
    p_source_type, p_source_id, 'system'
  ) returning id into v_journal;

  insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
  values (v_journal, 1, v_cogs,  round(p_amount, 2), 0, 'Cost of goods sold'),
         (v_journal, 2, v_stock, 0, round(p_amount, 2), 'Stock out');

  perform public.fin_assert_balanced(v_journal);
  return v_journal;
end;
$$;

grant execute on function public.fin_post_cogs(text, uuid, text, date, numeric, text) to authenticated;

-- ---------------------------------------------------------------------
-- 3. POS sales: the cost is already on the sale lines
-- ---------------------------------------------------------------------

create or replace function public.fin_cost_pos_sale(p_sale_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s      record;
  v_cost numeric;
begin
  select * into s from public.sales where id = p_sale_id;
  if not found then return null; end if;

  select sum(coalesce(si.line_cogs, 0)) into v_cost
    from public.sale_items si where si.sale_id = s.id;

  return public.fin_post_cogs(
    'pos_sale_cogs', s.id, s.store_id,
    coalesce(s.created_at::date, current_date), v_cost,
    'Cost · sale ' || coalesce(s.sale_ref, left(s.id::text, 8)));
end;
$$;

grant execute on function public.fin_cost_pos_sale(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Online orders: the CRM carries no cost, so look it up
-- ---------------------------------------------------------------------
-- msgr_order_items identifies an item by barcode, which is the POS SKU.
-- Anything that does not match is left out of the cost rather than guessed,
-- and shows up in fin_online_cost_gaps.

create or replace function public.fin_cost_online_order(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  o      record;
  v_cost numeric;
  v_store text;
begin
  select * into o from public.msgr_orders where id = p_order_id;
  if not found then return null; end if;

  v_store := public.fin_shop_store(o.shop_id);

  select sum(round(public.item_cost(p.id, null) * i.qty, 2)) into v_cost
    from public.msgr_order_items i
    join public.products p on p.sku = i.barcode
   where i.order_id = o.id and coalesce(i.qty, 0) > 0;

  return public.fin_post_cogs(
    'msgr_order_cogs', o.id, v_store,
    coalesce(o.order_date, current_date), v_cost,
    'Cost · online order #' || coalesce(o.order_no::text, ''));
end;
$$;

grant execute on function public.fin_cost_online_order(uuid) to authenticated;

create or replace view public.fin_online_cost_gaps as
select o.id as order_id,
       o.order_no,
       o.order_date,
       i.barcode,
       i.description,
       i.qty
from public.msgr_orders o
join public.msgr_order_items i on i.order_id = o.id
where coalesce(o.status, '') not in ('pending', 'cancelled', 'void')
  and not exists (select 1 from public.products p where p.sku = i.barcode);

grant select on public.fin_online_cost_gaps to authenticated;

-- ---------------------------------------------------------------------
-- 5. Hook the cost onto the posting that already runs
-- ---------------------------------------------------------------------
-- Wrapping rather than rewriting: the sale posts first, then its cost. A
-- failure to cost must not lose the sale, so it is logged like any other
-- sync problem.

create or replace function public.fin_cost_after_sale_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    perform set_config('fin.system', 'on', true);
    perform public.fin_cost_pos_sale(new.id);
    perform set_config('fin.system', 'off', true);
  exception when others then
    perform set_config('fin.system', 'off', true);
    insert into public.fin_sync_errors (source_type, source_id, message)
    values ('pos_sale_cogs', new.id, sqlerrm);
  end;
  return null;
end;
$$;

drop trigger if exists trg_fin_cost_after_sale on public.sales;
create trigger trg_fin_cost_after_sale
  after insert or update on public.sales
  for each row execute function public.fin_cost_after_sale_trigger();

create or replace function public.fin_cost_after_order_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if coalesce(new.status, '') in ('shipped', 'delivered')
       or lower(coalesce(new.delivery_status, '')) in ('done', 'delivered') then
      perform set_config('fin.system', 'on', true);
      perform public.fin_cost_online_order(new.id);
      perform set_config('fin.system', 'off', true);
    end if;
  exception when others then
    perform set_config('fin.system', 'off', true);
    insert into public.fin_sync_errors (source_type, source_id, message)
    values ('msgr_order_cogs', new.id, sqlerrm);
  end;
  return null;
end;
$$;

drop trigger if exists trg_fin_cost_after_order on public.msgr_orders;
create trigger trg_fin_cost_after_order
  after insert or update on public.msgr_orders
  for each row execute function public.fin_cost_after_order_trigger();

-- ---------------------------------------------------------------------
-- 6. Cost whatever is already in the books
-- ---------------------------------------------------------------------

create or replace function public.fin_cost_backfill(p_limit integer default 1000)
returns table (source text, costed integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  n_sale integer := 0;
  n_online integer := 0;
begin
  perform set_config('fin.system', 'on', true);

  for r in
    select s.id from public.sales s
    where not exists (select 1 from public.fin_journals j
                       where j.source_type = 'pos_sale_cogs' and j.source_id = s.id)
    order by s.created_at
    limit p_limit
  loop
    if public.fin_cost_pos_sale(r.id) is not null then n_sale := n_sale + 1; end if;
  end loop;

  for r in
    select o.id from public.msgr_orders o
    where coalesce(o.status, '') in ('shipped', 'delivered')
      and not exists (select 1 from public.fin_journals j
                       where j.source_type = 'msgr_order_cogs' and j.source_id = o.id)
    order by o.created_at
    limit p_limit
  loop
    if public.fin_cost_online_order(r.id) is not null then n_online := n_online + 1; end if;
  end loop;

  perform set_config('fin.system', 'off', true);

  return query select 'pos_sale'::text, n_sale
         union all select 'online_order'::text, n_online;
end;
$$;

grant execute on function public.fin_cost_backfill(integer) to authenticated;
