-- Online orders post the way the business actually works
--
-- Until now an online order became a sale the moment it was confirmed, its
-- deposit was treated as part-payment of that sale, and everything unpaid sat
-- in one receivable. Three things were wrong with that:
--
--   * a confirmed order is a promise. The goods leave the next day, after the
--     transfer from the main warehouse, so revenue was booked before anything
--     was delivered.
--   * a deposit taken before delivery is money we owe back if the order falls
--     over. It is a liability (2120), not revenue and not a settled invoice.
--   * COD money a courier is holding is not owed by the customer any more. It
--     is owed by the courier, and if the two sit in one account nobody can say
--     whether a late balance means chase the customer or chase the partner.
--
-- Now:
--   confirmed / packed   deposit only          Dr cash   Cr 2120
--   shipped              invoice raised        Dr 1210   Cr 4020 / 4110
--                        deposit applied       Dr 2120   Cr 1210
--   delivered            courier holds cash    Dr 1220   Cr 1210
--   partner remits       fin_settle_partner()  Dr cash + Dr 5610   Cr 1220
--
-- fin_settings.revenue_on = 'order' restores the old timing without a code
-- change. Idempotent: every leg is keyed on its own reference.

-- ---------------------------------------------------------------------
-- 1. Which delivery partner an order went out with
-- ---------------------------------------------------------------------
-- msgr_orders.delivery_method is free text typed by the online team, so the
-- match is loose: exact name first, then either string contained in the other.

create or replace function public.fin_delivery_partner_for(p_method text)
returns public.fin_delivery_partners
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.* from public.fin_delivery_partners p
  where p.is_active
    and nullif(trim(coalesce(p_method, '')), '') is not null
    and (
      lower(p.name) = lower(trim(p_method))
      or lower(trim(p_method)) like '%' || lower(p.name) || '%'
      or lower(p.name) like '%' || lower(trim(p_method)) || '%'
    )
  order by length(p.name) desc
  limit 1;
$$;

grant execute on function public.fin_delivery_partner_for(text) to authenticated;

-- ---------------------------------------------------------------------
-- 2. Posting an online order
-- ---------------------------------------------------------------------

create or replace function public.fin_post_online_order(
  p_order_id uuid,
  p_include_pending boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  o           record;
  pay         record;
  dep         record;
  v_store     text;
  v_items     jsonb;
  v_voucher   uuid;
  v_party     uuid;
  v_code      text;
  v_paid      numeric;
  v_settled   numeric;
  v_delta     numeric;
  v_recognise boolean;
  v_is_cod    boolean;
  v_ar_code   text;
  v_deposit_account text;
  v_due       numeric;
  v_apply     numeric;
  v_partner   public.fin_delivery_partners;
  v_name      text;
begin
  perform set_config('fin.system', 'on', true);

  select * into o from public.msgr_orders where id = p_order_id;

  if not found
     or coalesce(o.status, '') in ('cancelled', 'void')
     or (not p_include_pending and coalesce(o.status, 'pending') = 'pending') then
    perform set_config('fin.system', 'off', true);
    return null;
  end if;

  v_store := public.fin_shop_store(o.shop_id);
  select c.customer_id into v_party
    from public.msgr_contacts c where c.id = o.contact_id;
  v_name := coalesce(nullif(o.customer_name, ''), o.phone, 'Online customer');

  v_is_cod := lower(coalesce(o.payment_method, 'cod')) = 'cod';
  v_deposit_account := coalesce(
    (select value from public.fin_settings where key = 'customer_deposit_account'), '2120');

  -- Revenue timing
  v_recognise :=
       coalesce((select value from public.fin_settings where key = 'revenue_on'), 'invoice') = 'order'
    or coalesce(o.status, '') in ('shipped', 'delivered')
    or lower(coalesce(o.delivery_status, '')) in ('done', 'delivered', 'shipped');

  -- COD invoices are owed by a customer the courier has not reached yet
  v_ar_code := case when v_is_cod
                    then coalesce((select value from public.fin_settings where key = 'cod_account'), '1210')
                    else null end;

  select id into v_voucher from public.fin_vouchers
   where source_type = 'msgr_order' and source_id = o.id;

  -- ---------------- money in before there is a sale ----------------
  if v_voucher is null and not v_recognise then
    for pay in
      select p.* from public.msgr_order_payments p
      where p.order_id = o.id
        and coalesce(p.amount, 0) > 0
        and not exists (select 1 from public.fin_payments fp
                         where fp.reference = 'msgr_deposit:' || o.id::text || ':' || p.id::text)
    loop
      select code into v_code from public.fin_accounts
       where id = public.fin_method_account(
                    coalesce(nullif(pay.channel_name, ''), o.payment_method), v_store);

      perform public.fin_record_payment(jsonb_build_object(
        'payment_date', coalesce(pay.paid_at, o.order_date, current_date)::text,
        'direction', 'in',
        'store_id', v_store,
        'account_code', v_code,
        'ctrl_account_code', v_deposit_account,   -- Cr 2120, not a receivable
        'method', coalesce(nullif(pay.channel_name, ''), o.payment_method),
        'party_type', case when v_party is not null then 'customer' else 'other' end,
        'party_id', v_party,
        'party_name', v_name,
        'amount', pay.amount,
        'reference', 'msgr_deposit:' || o.id::text || ':' || pay.id::text,
        'note', coalesce(pay.note, 'Deposit on online order #' || coalesce(o.order_no::text, ''))
      ));
    end loop;

    -- A deposit typed on the order itself, with no payment row behind it
      -- amount_received defaults to 0 rather than null, so coalesce() between
    -- the two always picked 0 and a deposit typed on the order alone was
    -- never booked. Take whichever is larger.
    v_paid := greatest(coalesce(o.amount_received, 0), coalesce(o.advance_payment, 0))
              - coalesce((select sum(amount) from public.msgr_order_payments
                           where order_id = o.id and coalesce(amount, 0) > 0), 0);

    if round(v_paid, 2) > 0
       and not exists (select 1 from public.fin_payments
                        where reference = 'msgr_deposit:' || o.id::text || ':advance') then
      select code into v_code from public.fin_accounts
       where id = public.fin_method_account(o.payment_method, v_store);

      perform public.fin_record_payment(jsonb_build_object(
        'payment_date', coalesce(o.order_date, current_date)::text,
        'direction', 'in',
        'store_id', v_store,
        'account_code', v_code,
        'ctrl_account_code', v_deposit_account,
        'method', o.payment_method,
        'party_type', case when v_party is not null then 'customer' else 'other' end,
        'party_id', v_party,
        'party_name', v_name,
        'amount', round(v_paid, 2),
        'reference', 'msgr_deposit:' || o.id::text || ':advance',
        'note', 'Deposit on online order #' || coalesce(o.order_no::text, '')
      ));
    end if;

    perform set_config('fin.system', 'off', true);
    return null;            -- no sale yet, by design
  end if;

  -- ---------------- the invoice ----------------
  if v_voucher is null then
    select jsonb_agg(jsonb_build_object(
             'description', coalesce(nullif(i.description, ''), i.barcode, 'Item'),
             'qty', i.qty,
             'unit_price', i.unit_price,
             'account_code', '4020'))
      into v_items
    from public.msgr_order_items i
    where i.order_id = o.id and coalesce(i.qty, 0) > 0;

    if v_items is null then
      v_items := jsonb_build_array(jsonb_build_object(
        'description', 'Online order #' || coalesce(o.order_no::text, ''),
        'qty', 1,
        'unit_price', coalesce(o.grand_total, 0)
                      + coalesce(o.discount, 0) - coalesce(o.delivery_fee, 0),
        'account_code', '4020'));
    end if;

    if coalesce(o.delivery_fee, 0) > 0 then
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'description', 'Delivery',
        'qty', 1,
        'unit_price', o.delivery_fee,
        'account_code', '4110'));
    end if;

    v_voucher := public.fin_save_voucher(jsonb_build_object(
      'kind', 'sale',
      'voucher_date', coalesce(o.order_date, o.created_at::date)::text,
      'store_id', v_store,
      'channel', 'online',
      'sale_rep_name', o.sales_person_name,
      'party_type', case when v_party is not null then 'customer' else 'other' end,
      'party_id', v_party,
      'party_name', v_name,
      'trade_discount', coalesce(o.discount, 0),
      'ar_account_code', v_ar_code,
      'source_type', 'msgr_order',
      'source_id', o.id,
      'note', 'Online order #' || coalesce(o.order_no::text, '') ||
              coalesce(' · ' || nullif(o.order_channel_name, ''), ''),
      'items', v_items
    ));
  end if;

  -- ---------------- deposits held against this order ----------------
  -- The cash came in earlier and sits in 2120. Move it onto the invoice:
  -- the receipt is allocated, and 2120 is cleared against the control
  -- account the invoice used.
  for dep in
    select fp.* from public.fin_payments fp
    where fp.reference like 'msgr_deposit:' || o.id::text || ':%'
      and coalesce(fp.unallocated, 0) > 0
    order by fp.payment_date, fp.created_at
  loop
    select greatest(v.total - coalesce(v.paid_amount, 0) - coalesce(v.discount_taken, 0), 0)
      into v_due from public.fin_vouchers v where v.id = v_voucher;
    exit when coalesce(v_due, 0) <= 0;

    v_apply := least(dep.unallocated, v_due);

    insert into public.fin_payment_allocations (payment_id, voucher_id, amount)
    values (dep.id, v_voucher, v_apply);

    update public.fin_payments
       set unallocated = unallocated - v_apply
     where id = dep.id;

    perform public.fin_save_journal(jsonb_build_object(
      'journal_date', coalesce(o.order_date, current_date)::text,
      'store_id', v_store,
      'memo', 'Deposit applied · online order #' || coalesce(o.order_no::text, ''),
      'lines', jsonb_build_array(
        jsonb_build_object('account_code', v_deposit_account, 'debit', v_apply, 'credit', 0,
                           'memo', 'Deposit released'),
        jsonb_build_object('account_code', coalesce(
                             (select control_account_code from public.fin_vouchers where id = v_voucher),
                             '1200'),
                           'debit', 0, 'credit', v_apply, 'memo', v_name))
    ));

    perform public.fin_refresh_voucher(v_voucher);
  end loop;

  -- ---------------- payments taken after the invoice ----------------
  for pay in
    select p.* from public.msgr_order_payments p
    where p.order_id = o.id
      and coalesce(p.amount, 0) > 0
      and not exists (select 1 from public.fin_payments fp
                       where fp.reference in (
                         'msgr_payment:' || p.id::text,
                         'msgr_deposit:' || o.id::text || ':' || p.id::text))
  loop
    select code into v_code from public.fin_accounts
     where id = public.fin_method_account(
                  coalesce(nullif(pay.channel_name, ''), o.payment_method), v_store);

    perform public.fin_record_payment(jsonb_build_object(
      'payment_date', coalesce(pay.paid_at, o.order_date, current_date)::text,
      'direction', 'in',
      'store_id', v_store,
      'account_code', v_code,
      'method', coalesce(nullif(pay.channel_name, ''), o.payment_method),
      'party_type', case when v_party is not null then 'customer' else 'other' end,
      'party_id', v_party,
      'party_name', v_name,
      'amount', pay.amount,
      'reference', 'msgr_payment:' || pay.id::text,
      'note', pay.note,
      'allocations', jsonb_build_array(jsonb_build_object(
        'voucher_id', v_voucher, 'amount', pay.amount))
    ));
  end loop;

  -- An advance typed on the order with no payment row, after recognition
  v_paid := greatest(coalesce(o.amount_received, 0), coalesce(o.advance_payment, 0));
  select paid_amount + discount_taken into v_settled
    from public.fin_vouchers where id = v_voucher;
  v_delta := round(v_paid - coalesce(v_settled, 0), 2);

  if v_delta > 0
     and not exists (select 1 from public.fin_payments
                      where reference = 'msgr_order_advance:' || o.id::text) then
    select code into v_code from public.fin_accounts
     where id = public.fin_method_account(o.payment_method, v_store);

    perform public.fin_record_payment(jsonb_build_object(
      'payment_date', coalesce(o.order_date, current_date)::text,
      'direction', 'in',
      'store_id', v_store,
      'account_code', v_code,
      'method', o.payment_method,
      'party_type', case when v_party is not null then 'customer' else 'other' end,
      'party_id', v_party,
      'party_name', v_name,
      'amount', v_delta,
      'reference', 'msgr_order_advance:' || o.id::text,
      'allocations', jsonb_build_array(jsonb_build_object(
        'voucher_id', v_voucher, 'amount', v_delta))
    ));
  end if;

  -- ---------------- the courier is now holding the cash ----------------
  if v_is_cod
     and (coalesce(o.status, '') = 'delivered'
          or lower(coalesce(o.delivery_status, '')) in ('done', 'delivered')) then

    v_partner := public.fin_delivery_partner_for(o.delivery_method);

    select greatest(v.total - coalesce(v.paid_amount, 0) - coalesce(v.discount_taken, 0), 0)
      into v_due from public.fin_vouchers v where v.id = v_voucher;

    if coalesce(v_due, 0) > 0
       and not exists (select 1 from public.fin_payments
                        where reference = 'msgr_cod_partner:' || o.id::text) then
      perform public.fin_record_payment(jsonb_build_object(
        'payment_date', current_date::text,
        'direction', 'in',
        'store_id', v_store,
        'account_code', coalesce(v_partner.ar_account_code,
                                 (select value from public.fin_settings where key = 'partner_ar_account'),
                                 '1220'),
        'method', 'cod',
        'party_type', 'other',
        'party_name', coalesce(v_partner.name, nullif(o.delivery_method, ''), 'Delivery partner'),
        'amount', v_due,
        'reference', 'msgr_cod_partner:' || o.id::text,
        'note', 'COD collected · online order #' || coalesce(o.order_no::text, ''),
        'allocations', jsonb_build_array(jsonb_build_object(
          'voucher_id', v_voucher, 'amount', v_due))
      ));
    end if;
  end if;

  perform set_config('fin.system', 'off', true);
  return v_voucher;
end;
$$;

grant execute on function public.fin_post_online_order(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- 3. The partner pays us, less their commission
-- ---------------------------------------------------------------------

create or replace function public.fin_settle_partner(
  p_partner_id   uuid,
  p_amount       numeric,          -- cash actually received
  p_commission   numeric default 0,
  p_account_code text default null, -- where the cash landed; default 1000
  p_date         date default null,
  p_store_id     text default null,
  p_note         text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_partner public.fin_delivery_partners;
  v_store   text;
  v_cash    text;
  v_journal uuid;
begin
  select * into v_partner from public.fin_delivery_partners where id = p_partner_id;
  if not found then
    raise exception 'Unknown delivery partner %', p_partner_id;
  end if;
  if coalesce(p_amount, 0) <= 0 then
    raise exception 'Settlement amount must be greater than zero';
  end if;

  v_store := coalesce(p_store_id,
                      (select value from public.fin_settings where key = 'online_store'));
  v_cash  := coalesce(nullif(p_account_code, ''),
                      (select value from public.fin_settings where key = 'cash_account'), '1000');

  v_journal := public.fin_save_journal(jsonb_build_object(
    'journal_date', coalesce(p_date, current_date)::text,
    'store_id', v_store,
    'memo', coalesce(p_note, 'Settlement · ' || v_partner.name),
    'lines',
      jsonb_build_array(
        jsonb_build_object('account_code', v_cash, 'debit', p_amount, 'credit', 0,
                           'memo', v_partner.name))
      || case when coalesce(p_commission, 0) > 0
              then jsonb_build_array(jsonb_build_object(
                     'account_code', v_partner.commission_account_code,
                     'debit', p_commission, 'credit', 0, 'memo', 'Commission'))
              else '[]'::jsonb end
      || jsonb_build_array(jsonb_build_object(
           'account_code', v_partner.ar_account_code,
           'debit', 0, 'credit', coalesce(p_amount, 0) + coalesce(p_commission, 0),
           'memo', 'COD settled'))
  ));

  return v_journal;
end;
$$;

grant execute on function public.fin_settle_partner(uuid, numeric, numeric, text, date, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Each partner gets its own receivable account
-- ---------------------------------------------------------------------
-- Four couriers sharing 1220 cannot be told apart on a trial balance, and
-- matching them by the name typed on a journal line is guesswork. Each one
-- gets a child of 1220 instead, so the balance IS the account.

create or replace function public.fin_partner_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code text;
begin
  -- Only when the caller left the shared default in place
  if coalesce(new.ar_account_code, '1220') <> '1220' then
    return new;
  end if;

  select to_char(n, 'FM0000') into v_code
  from generate_series(1221, 1299) n
  where not exists (select 1 from public.fin_accounts a where a.code = to_char(n, 'FM0000'))
  order by n
  limit 1;

  if v_code is null then
    return new;                      -- out of codes: keep the shared account
  end if;

  insert into public.fin_accounts (code, name, name_my, type, parent_code, sort_order)
  values (v_code, 'AR - ' || new.name, 'ရရန်ရှိ — ' || coalesce(new.name_my, new.name),
          'asset', '1220', 32)
  on conflict (code) do nothing;

  new.ar_account_code := v_code;
  return new;
end;
$$;

drop trigger if exists trg_fin_partner_account on public.fin_delivery_partners;
create trigger trg_fin_partner_account
  before insert on public.fin_delivery_partners
  for each row execute function public.fin_partner_account();

-- Partners added before this migration keep 1220; give them one too
do $$
declare r record; v_code text;
begin
  for r in select * from public.fin_delivery_partners where coalesce(ar_account_code,'1220') = '1220' loop
    select to_char(n, 'FM0000') into v_code
    from generate_series(1221, 1299) n
    where not exists (select 1 from public.fin_accounts a where a.code = to_char(n, 'FM0000'))
    order by n limit 1;
    exit when v_code is null;
    insert into public.fin_accounts (code, name, name_my, type, parent_code, sort_order)
    values (v_code, 'AR - ' || r.name, 'ရရန်ရှိ — ' || coalesce(r.name_my, r.name),
            'asset', '1220', 32)
    on conflict (code) do nothing;
    update public.fin_delivery_partners set ar_account_code = v_code where id = r.id;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. What each partner still owes
-- ---------------------------------------------------------------------

drop view if exists public.fin_partner_balances;
create view public.fin_partner_balances as
select p.id   as partner_id,
       p.name as partner,
       p.ar_account_code,
       p.commission_percent,
       p.settle_days,
       coalesce(sum(l.debit - l.credit), 0) as owed_to_us
from public.fin_delivery_partners p
left join public.fin_accounts a on a.code = p.ar_account_code
left join public.fin_journal_lines l on l.account_id = a.id
group by p.id, p.name, p.ar_account_code, p.commission_percent, p.settle_days;

grant select on public.fin_partner_balances to authenticated;
