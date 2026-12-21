-- A voucher remembers its control account, and receipts respect it
--
-- Every sale debited fin_settings.ar_account (1200) and every receipt
-- credited the same, so a COD sale that belongs in 1210 could not be posted:
-- the invoice would sit in one account and its receipt clear another,
-- leaving both balances wrong.
--
-- Three changes:
--   * fin_vouchers.control_account_code records which account the invoice used
--   * fin_save_voucher accepts ar_account_code / ap_account_code
--   * fin_record_payment credits that same account (explicit code first, then
--     the allocated vouchers' shared one, then the setting)
--
-- Both functions are rebuilt verbatim from 20260907000001_finance_module.sql
-- apart from those blocks. Nothing that does not pass a code changes.

alter table public.fin_vouchers
  add column if not exists control_account_code text;

create index if not exists fin_vouchers_control_account_idx
  on public.fin_vouchers (control_account_code);

-- Existing vouchers used the defaults
update public.fin_vouchers v
   set control_account_code = case
         when v.kind in ('sale','income')
           then (select value from public.fin_settings where key = 'ar_account')
         else (select value from public.fin_settings where key = 'ap_account') end
 where v.control_account_code is null;

create or replace function public.fin_save_voucher(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id        uuid := nullif(p->>'id','')::uuid;
  v_kind      text := p->>'kind';
  v_store     text := nullif(p->>'store_id','');
  v_date      date := coalesce((p->>'voucher_date')::date, current_date);
  v_trade     numeric := coalesce((p->>'trade_discount')::numeric, 0);
  v_taxpct    numeric := coalesce((p->>'tax_percent')::numeric, 0);
  v_subtotal  numeric := 0;
  v_taxable   numeric;
  v_tax       numeric;
  v_total     numeric;
  v_no        text;
  v_journal   uuid;
  v_line      jsonb;
  v_i         integer := 0;
  v_email     text := coalesce((select email from public.profiles where id = auth.uid()), 'system');
  v_ctrl      uuid;
  v_default   uuid;
  v_acct      uuid;
  v_amount    numeric;
begin
  if v_kind not in ('sale','purchase','income','expense') then
    raise exception 'Unknown voucher kind %', v_kind;
  end if;
  if not public.fin_can_write(v_store) then
    raise exception 'Not allowed to write finance rows for store %', v_store;
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p->'items','[]'::jsonb)) loop
    v_subtotal := v_subtotal
      + round(coalesce((v_line->>'qty')::numeric,0)
            * coalesce((v_line->>'unit_price')::numeric,0)
            * (1 - coalesce((v_line->>'trade_discount_pct')::numeric,0) / 100), 2);
  end loop;

  v_taxable := v_subtotal - v_trade;
  v_tax     := round(v_taxable * v_taxpct / 100, 2);
  v_total   := v_taxable + v_tax;

  if v_id is null then
    v_no := public.next_fin_no(v_kind, v_store);
    insert into public.fin_vouchers (
      voucher_no, kind, voucher_date, due_date, store_id, channel,
      sale_rep_id, sale_rep_name, party_type, party_id, party_name,
      subtotal, trade_discount, cash_discount_pct, cash_discount_days,
      tax_percent, tax_amount, total, status, source_type, source_id,
      note, created_by
    ) values (
      v_no, v_kind, v_date, nullif(p->>'due_date','')::date, v_store,
      nullif(p->>'channel',''), nullif(p->>'sale_rep_id','')::uuid,
      nullif(p->>'sale_rep_name',''),
      coalesce(nullif(p->>'party_type',''),'other'), nullif(p->>'party_id','')::uuid,
      nullif(p->>'party_name',''),
      v_subtotal, v_trade, coalesce((p->>'cash_discount_pct')::numeric,0),
      nullif(p->>'cash_discount_days','')::int,
      v_taxpct, v_tax, v_total, coalesce(nullif(p->>'status',''),'unpaid'),
      nullif(p->>'source_type',''), nullif(p->>'source_id','')::uuid,
      nullif(p->>'note',''), v_email
    ) returning id into v_id;
  else
    -- Editing a voucher rewrites its lines and its journal; allocations
    -- already made against it are left alone and re-checked at the end.
    update public.fin_vouchers set
      voucher_date = v_date,
      due_date     = nullif(p->>'due_date','')::date,
      store_id     = v_store,
      channel      = nullif(p->>'channel',''),
      sale_rep_id  = nullif(p->>'sale_rep_id','')::uuid,
      sale_rep_name= nullif(p->>'sale_rep_name',''),
      party_type   = coalesce(nullif(p->>'party_type',''),'other'),
      party_id     = nullif(p->>'party_id','')::uuid,
      party_name   = nullif(p->>'party_name',''),
      subtotal     = v_subtotal,
      trade_discount = v_trade,
      cash_discount_pct = coalesce((p->>'cash_discount_pct')::numeric,0),
      cash_discount_days = nullif(p->>'cash_discount_days','')::int,
      tax_percent  = v_taxpct,
      tax_amount   = v_tax,
      total        = v_total,
      note         = nullif(p->>'note',''),
      updated_at   = now()
    where id = v_id;

    delete from public.fin_voucher_items where voucher_id = v_id;
    delete from public.fin_journals
      where source_type = 'voucher' and source_id = v_id;
  end if;

  v_default := case v_kind
    when 'sale'     then public.fin_setting_account('sales_account')
    when 'income'   then public.fin_account_by_code('4100')
    when 'purchase' then public.fin_setting_account('purchase_account')
    else public.fin_account_by_code('5900')
  end;

  for v_line in select * from jsonb_array_elements(coalesce(p->'items','[]'::jsonb)) loop
    v_i := v_i + 1;
    insert into public.fin_voucher_items (
      voucher_id, line_no, product_id, description, qty, unit_price,
      trade_discount_pct, line_total, account_id
    ) values (
      v_id, v_i, nullif(v_line->>'product_id','')::uuid,
      coalesce(nullif(v_line->>'description',''),'-'),
      coalesce((v_line->>'qty')::numeric,0),
      coalesce((v_line->>'unit_price')::numeric,0),
      coalesce((v_line->>'trade_discount_pct')::numeric,0),
      round(coalesce((v_line->>'qty')::numeric,0)
          * coalesce((v_line->>'unit_price')::numeric,0)
          * (1 - coalesce((v_line->>'trade_discount_pct')::numeric,0)/100), 2),
      coalesce(public.fin_account_by_code(nullif(v_line->>'account_code','')), v_default)
    );
  end loop;

  -- ---------------- journal ----------------
  if coalesce(p->>'status','unpaid') <> 'draft' then
    insert into public.fin_journals (
      journal_no, journal_date, journal_type, store_id, memo,
      source_type, source_id, created_by
    ) values (
      public.next_fin_no('journal', v_store), v_date,
      case when v_kind in ('sale','income') then 'sale' else 'purchase' end,
      v_store,
      coalesce(nullif(p->>'party_name',''),'') || ' · ' ||
        (select voucher_no from public.fin_vouchers where id = v_id),
      'voucher', v_id, v_email
    ) returning id into v_journal;

    -- The caller may name the control account, so a COD sale sits in 1210
    -- and a consignment purchase in 2030 while everything else keeps the
    -- default from fin_settings.
    v_ctrl := (select a.id from public.fin_accounts a
                where a.code = nullif(p->>(case when v_kind in ('sale','income')
                                                then 'ar_account_code'
                                                else 'ap_account_code' end), '')
                  and a.is_active);
    if v_ctrl is null then
      v_ctrl := case when v_kind in ('sale','income')
                     then public.fin_setting_account('ar_account')
                     else public.fin_setting_account('ap_account') end;
    end if;

    -- Remembered on the voucher so a later receipt credits the same
    -- account the invoice debited.
    update public.fin_vouchers
       set control_account_code = (select code from public.fin_accounts where id = v_ctrl)
     where id = v_id;

    if v_kind in ('sale','income') then
      -- Dr receivable, Cr income, Cr tax; trade discount is netted off
      insert into public.fin_journal_lines
        (journal_id, line_no, account_id, debit, credit, party_type, party_id, party_name, memo)
      values (v_journal, 1, v_ctrl, v_total, 0,
              p->>'party_type', nullif(p->>'party_id','')::uuid, p->>'party_name', 'Invoice');

      v_i := 1;
      for v_acct, v_amount in
        select account_id, sum(line_total) from public.fin_voucher_items
        where voucher_id = v_id group by account_id
      loop
        v_i := v_i + 1;
        insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
        values (v_journal, v_i, v_acct, 0,
                round(v_amount * (case when v_subtotal > 0
                                       then (v_subtotal - v_trade) / v_subtotal else 1 end), 2),
                'Revenue');
      end loop;

      if v_tax > 0 then
        insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
        values (v_journal, v_i + 1, public.fin_setting_account('tax_account'), 0, v_tax, 'Tax');
      end if;
    else
      -- Dr expense/purchase, Dr tax, Cr payable
      v_i := 0;
      for v_acct, v_amount in
        select account_id, sum(line_total) from public.fin_voucher_items
        where voucher_id = v_id group by account_id
      loop
        v_i := v_i + 1;
        insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
        values (v_journal, v_i, v_acct,
                round(v_amount * (case when v_subtotal > 0
                                       then (v_subtotal - v_trade) / v_subtotal else 1 end), 2),
                0, 'Purchase');
      end loop;

      if v_tax > 0 then
        v_i := v_i + 1;
        insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
        values (v_journal, v_i, public.fin_setting_account('tax_account'), v_tax, 0, 'Tax');
      end if;

      insert into public.fin_journal_lines
        (journal_id, line_no, account_id, debit, credit, party_type, party_id, party_name, memo)
      values (v_journal, v_i + 1, v_ctrl, 0, v_total,
              p->>'party_type', nullif(p->>'party_id','')::uuid, p->>'party_name', 'Bill');
    end if;

    perform public.fin_assert_balanced(v_journal);
    update public.fin_vouchers set journal_id = v_journal where id = v_id;
  end if;

  -- ---------------- paid on the spot ----------------
  if coalesce((p->'payment'->>'amount')::numeric, 0) > 0 then
    perform public.fin_record_payment(jsonb_build_object(
      'payment_date', coalesce(p->'payment'->>'payment_date', v_date::text),
      'direction',    case when v_kind in ('sale','income') then 'in' else 'out' end,
      'store_id',     v_store,
      'account_code', coalesce(p->'payment'->>'account_code', '1000'),
      'method',       p->'payment'->>'method',
      'party_type',   p->>'party_type',
      'party_id',     p->>'party_id',
      'party_name',   p->>'party_name',
      'amount',       (p->'payment'->>'amount')::numeric,
      'allocations',  jsonb_build_array(jsonb_build_object(
                        'voucher_id', v_id,
                        'amount', (p->'payment'->>'amount')::numeric))
    ));
  end if;

  perform public.fin_refresh_voucher(v_id);
  return v_id;
end;
$$;

create or replace function public.fin_record_payment(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id       uuid;
  v_store    text := nullif(p->>'store_id','');
  v_dir      text := p->>'direction';
  v_date     date := coalesce((p->>'payment_date')::date, current_date);
  v_amount   numeric := coalesce((p->>'amount')::numeric, 0);
  v_disc     numeric := coalesce((p->>'discount_amount')::numeric, 0);
  v_account  uuid := coalesce(nullif(p->>'account_id','')::uuid,
                              public.fin_account_by_code(nullif(p->>'account_code','')),
                              public.fin_store_cash_account(v_store));
  v_alloc    jsonb;
  v_alloc_sum numeric := 0;
  v_disc_sum  numeric := 0;
  v_journal  uuid;
  v_ctrl     uuid;
  v_email    text := coalesce((select email from public.profiles where id = auth.uid()), 'system');
  v_i        integer := 0;
  v_vid      uuid;
begin
  if v_dir not in ('in','out') then
    raise exception 'direction must be in or out';
  end if;
  if not public.fin_can_write(v_store) then
    raise exception 'Not allowed to write finance rows for store %', v_store;
  end if;
  if v_amount <= 0 and v_disc <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;

  insert into public.fin_payments (
    payment_no, payment_date, direction, store_id, account_id, method,
    party_type, party_id, party_name, amount, discount_amount,
    reference, note, created_by
  ) values (
    public.next_fin_no(case when v_dir = 'in' then 'receipt' else 'payment' end, v_store),
    v_date, v_dir, v_store, v_account, nullif(p->>'method',''),
    coalesce(nullif(p->>'party_type',''),'other'), nullif(p->>'party_id','')::uuid,
    nullif(p->>'party_name',''), v_amount, v_disc,
    nullif(p->>'reference',''), nullif(p->>'note',''), v_email
  ) returning id into v_id;

  for v_alloc in select * from jsonb_array_elements(coalesce(p->'allocations','[]'::jsonb)) loop
    v_vid := (v_alloc->>'voucher_id')::uuid;
    insert into public.fin_payment_allocations (payment_id, voucher_id, amount, discount_amount)
    values (v_id, v_vid,
            coalesce((v_alloc->>'amount')::numeric, 0),
            coalesce((v_alloc->>'discount_amount')::numeric, 0));
    v_alloc_sum := v_alloc_sum + coalesce((v_alloc->>'amount')::numeric, 0);
    v_disc_sum  := v_disc_sum  + coalesce((v_alloc->>'discount_amount')::numeric, 0);
  end loop;

  if round(v_alloc_sum, 2) > round(v_amount, 2) then
    raise exception 'Allocated % is more than the payment amount %', v_alloc_sum, v_amount;
  end if;

  v_disc := greatest(v_disc, v_disc_sum);
  update public.fin_payments
     set unallocated = v_amount - v_alloc_sum, discount_amount = v_disc
   where id = v_id;

  -- ---------------- journal ----------------
  insert into public.fin_journals (
    journal_no, journal_date, journal_type, store_id, memo,
    source_type, source_id, created_by
  ) values (
    public.next_fin_no('journal', v_store), v_date,
    case when v_dir = 'in' then 'receipt' else 'payment' end,
    v_store,
    coalesce(nullif(p->>'party_name',''),'') || ' · ' ||
      (select payment_no from public.fin_payments where id = v_id),
    'payment', v_id, v_email
  ) returning id into v_journal;

  -- Credit the account the invoice actually debited. An explicit
  -- ctrl_account_code wins; otherwise, when every allocated voucher shares
  -- one control account, that one is used; otherwise the setting.
  v_ctrl := (select a.id from public.fin_accounts a
              where a.code = nullif(p->>'ctrl_account_code', '') and a.is_active);

  if v_ctrl is null then
    select a.id into v_ctrl
      from public.fin_payment_allocations pa
      join public.fin_vouchers v on v.id = pa.voucher_id
      join public.fin_accounts a on a.code = v.control_account_code
     where pa.payment_id = v_id
     group by a.id
    having count(*) = (select count(*) from public.fin_payment_allocations
                        where payment_id = v_id);
  end if;

  if v_ctrl is null then
    v_ctrl := case when v_dir = 'in'
                   then public.fin_setting_account('ar_account')
                   else public.fin_setting_account('ap_account') end;
  end if;

  if v_dir = 'in' then
    -- Dr cash/bank, Dr discount allowed, Cr receivable
    insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
    values (v_journal, 1, v_account, v_amount, 0, 'Receipt');
    v_i := 1;
    if v_disc > 0 then
      v_i := v_i + 1;
      insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
      values (v_journal, v_i, public.fin_setting_account('discount_allowed'), v_disc, 0, 'Cash discount');
    end if;
    insert into public.fin_journal_lines
      (journal_id, line_no, account_id, debit, credit, party_type, party_id, party_name, memo)
    values (v_journal, v_i + 1, v_ctrl, 0, v_amount + v_disc,
            p->>'party_type', nullif(p->>'party_id','')::uuid, p->>'party_name', 'Settlement');
  else
    -- Dr payable, Cr cash/bank, Cr discount received
    insert into public.fin_journal_lines
      (journal_id, line_no, account_id, debit, credit, party_type, party_id, party_name, memo)
    values (v_journal, 1, v_ctrl, v_amount + v_disc, 0,
            p->>'party_type', nullif(p->>'party_id','')::uuid, p->>'party_name', 'Settlement');
    insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
    values (v_journal, 2, v_account, 0, v_amount, 'Payment');
    if v_disc > 0 then
      insert into public.fin_journal_lines (journal_id, line_no, account_id, debit, credit, memo)
      values (v_journal, 3, public.fin_setting_account('discount_received'), 0, v_disc, 'Cash discount');
    end if;
  end if;

  perform public.fin_assert_balanced(v_journal);
  update public.fin_payments set journal_id = v_journal where id = v_id;

  for v_vid in select voucher_id from public.fin_payment_allocations where payment_id = v_id loop
    perform public.fin_refresh_voucher(v_vid);
  end loop;

  return v_id;
end;
$$;

grant execute on function public.fin_save_voucher(jsonb) to authenticated;
grant execute on function public.fin_record_payment(jsonb) to authenticated;
