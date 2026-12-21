-- Accounts for the flows we settled on, and the setup tables behind them
--
-- Codes follow the chart that is ALREADY in fin_accounts (1010 petty cash,
-- 1400 fixed assets, 2100 tax payable, 4010 wholesale, 4020 online, 5100
-- purchases, 5300 salaries ...). Nothing existing is renumbered, so no
-- posted journal has to be touched; the new accounts sit in the free slots.
--
-- Everything here is idempotent.

-- =====================================================================
-- 1. New accounts
-- =====================================================================

insert into public.fin_accounts (code, name, name_my, type, parent_code, is_cash, is_bank, is_control, sort_order)
values
  -- Receivables, split so you can see WHERE the money is stuck
  ('1210','AR - COD in transit',   'ရရန်ရှိ — COD (လမ်းမှာ)',        'asset',     '1200', false, false, false, 31),
  ('1220','AR - Delivery partner', 'ရရန်ရှိ — ပို့ဆောင်ကုမ္ပဏီ',      'asset',     '1200', false, false, false, 32),
  ('1230','AR - Other',            'ရရန်ရှိ — အခြား',                'asset',     '1200', false, false, false, 33),

  -- Stock that is not on a shelf
  ('1310','Goods in Transit',      'လမ်းမှာ ကုန်',                   'asset',     '1300', false, false, false, 41),
  ('1350','Consignment Stock',     'အပ်ကုန် (ကျွန်ုပ်တို့ဆီ)',        'asset',     '1300', false, false, false, 42),

  -- Money paid out before the goods arrive
  ('1500','Supplier Advance',      'ပေးသွင်းသူကို ငွေကြိုပေး',        'asset',     null,  false, false, false, 55),

  -- Payables
  ('2015','Goods Received Not Invoiced (GRNI)','ကုန်ရောက် bill မရသေး','liability','2000', false, false, false, 61),
  ('2030','Consignment Payable',   'အပ်ကုန် ပေးရန်',                 'liability', null,  false, false, false, 62),
  ('2040','Delivery Partner Payable','ပို့ဆောင်ကုမ္ပဏီ ပေးရန်',        'liability', null,  false, false, false, 63),
  ('2050','Salary Payable',        'လစာ ပေးရန်',                     'liability', null,  false, false, false, 64),
  ('2120','Customer Deposit',      'ဝယ်သူ စရံ',                      'liability', null,  false, false, false, 71),
  ('2130','Customer Refund Payable','ဝယ်သူကို ပြန်အမ်းရန်',           'liability', null,  false, false, false, 72),

  -- Income
  ('4110','Delivery Fee Income',   'ပို့ဆောင်ခ ရရှိ',                 'income',    '4100', false, false, false, 121),
  ('4120','Consignment Commission','အပ်ကုန် ကော်မရှင် ရရှိ',          'income',    '4100', false, false, false, 122),
  ('4130','Deposit Forfeited',     'စရံ သိမ်းရငွေ',                   'income',    '4100', false, false, false, 123),
  ('4900','Sales Returns',         'အရောင်း ပြန်လာ',                  'income',    null,  false, false, false, 135),

  -- Cost and expense
  ('5110','Stock Damage / Write-off','ကုန်ပျက်စီး / ဖျက်သိမ်း',        'expense',   null,  false, false, false, 151),
  ('5610','Delivery Partner Commission','ပို့ဆောင်ကုမ္ပဏီ ကော်မရှင်',  'expense',   '5600', false, false, false, 201),
  ('5800','Bank & Wallet Charges', 'ဘဏ် / Wallet ခ',                 'expense',   null,  false, false, false, 215)
on conflict (code) do nothing;

-- 4900 reduces revenue; it is an income-type contra account, so a debit
-- balance there is correct and the P&L subtracts it.
comment on table public.fin_accounts is
  'Chart of accounts. Editable: name, code, group and active flag. 4900 and '
  '5200 are contra accounts - a debit balance on them is normal.';

-- =====================================================================
-- 2. Settings these flows read
-- =====================================================================

insert into public.fin_settings (key, value, label) values
  ('cod_account',            '1210', 'COD not yet handed to a partner'),
  ('partner_ar_account',     '1220', 'Money a delivery partner holds'),
  ('partner_ap_account',     '2040', 'Fees owed to a delivery partner'),
  ('partner_commission_account','5610','Commission a partner deducts'),
  ('grni_account',           '2015', 'Goods received, invoice not in yet'),
  ('supplier_advance_account','1500', 'Cash paid before the PO is filled'),
  ('customer_deposit_account','2120', 'Deposit taken before delivery'),
  ('customer_refund_account','2130', 'Approved refund not yet paid'),
  ('deposit_forfeited_account','4130','Deposit kept on a cancelled order'),
  ('sales_return_account',   '4900', 'Contra revenue for returns'),
  ('damage_account',         '5110', 'Stock written off'),
  ('bank_charge_account',    '5800', 'Bank and wallet fees'),
  ('consignment_stock_account','1350','Other people goods on our shelves'),
  ('consignment_payable_account','2030','Owed once consigned goods sell'),
  ('consignment_commission_account','4120','Our cut on consigned sales'),
  ('goods_in_transit_account','1310', 'Paid for, not received yet'),
  -- Tax stays off until the company registers
  ('tax_enabled',            'false','Commercial tax on or off'),
  ('tax_rate',               '5',    'Commercial tax rate (%)'),
  ('tax_mode',               'inclusive','inclusive or exclusive'),
  -- Revenue is recognised when the invoice is raised, not when the order lands
  ('revenue_on',             'invoice','order or invoice')
on conflict (key) do nothing;

-- =====================================================================
-- 3. Delivery partners - no hardcoded list
-- =====================================================================

create table if not exists public.fin_delivery_partners (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null unique,
  name_my            text,
  phone              text,
  commission_percent numeric not null default 0 check (commission_percent >= 0),
  flat_fee           numeric not null default 0 check (flat_fee >= 0),
  ar_account_code    text not null default '1220',
  ap_account_code    text not null default '2040',
  commission_account_code text not null default '5610',
  settle_days        integer,                      -- how long they usually hold the cash
  is_active          boolean not null default true,
  note               text,
  created_at         timestamptz not null default now()
);

alter table public.fin_delivery_partners enable row level security;

drop policy if exists fin_delivery_partners_read on public.fin_delivery_partners;
create policy fin_delivery_partners_read on public.fin_delivery_partners
  for select to authenticated using (public.is_finance());

drop policy if exists fin_delivery_partners_write on public.fin_delivery_partners;
create policy fin_delivery_partners_write on public.fin_delivery_partners
  for all to authenticated using (public.fin_is_admin()) with check (public.fin_is_admin());

-- =====================================================================
-- 4. Expense categories - each one points at an account
-- =====================================================================

create table if not exists public.fin_expense_categories (
  id           uuid primary key default gen_random_uuid(),
  name         text not null unique,
  name_my      text,
  account_code text not null references public.fin_accounts(code),
  is_active    boolean not null default true,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now()
);

alter table public.fin_expense_categories enable row level security;

drop policy if exists fin_expense_categories_read on public.fin_expense_categories;
create policy fin_expense_categories_read on public.fin_expense_categories
  for select to authenticated using (public.is_finance());

drop policy if exists fin_expense_categories_write on public.fin_expense_categories;
create policy fin_expense_categories_write on public.fin_expense_categories
  for all to authenticated using (public.fin_is_admin()) with check (public.fin_is_admin());

insert into public.fin_expense_categories (name, name_my, account_code, sort_order) values
  ('Salaries & Wages',  'လစာ',                 '5300', 10),
  ('Rent',              'အငှားခ',              '5400', 20),
  ('Utilities',         'မီး / ရေ / ဖုန်း',      '5500', 30),
  ('Transport',         'သယ်ယူပို့ဆောင်ခ',      '5600', 40),
  ('Marketing',         'ကြော်ငြာ',            '5700', 50),
  ('Bank & Wallet Fees','ဘဏ် / Wallet ခ',      '5800', 60),
  ('Other',             'အခြား',               '5900', 90)
on conflict (name) do nothing;

-- =====================================================================
-- 5. Cost centres - a dimension, not more account codes
-- =====================================================================
-- profiles.department is a 5-value enum, so a new team cannot be added
-- without a schema change. Finance keeps its own list and can add to it.

create table if not exists public.fin_cost_centers (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  name       text not null,
  name_my    text,
  store_id   text references public.stores(id) on delete set null,
  is_active  boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.fin_cost_centers enable row level security;

drop policy if exists fin_cost_centers_read on public.fin_cost_centers;
create policy fin_cost_centers_read on public.fin_cost_centers
  for select to authenticated using (public.is_finance());

drop policy if exists fin_cost_centers_write on public.fin_cost_centers;
create policy fin_cost_centers_write on public.fin_cost_centers
  for all to authenticated using (public.fin_is_admin()) with check (public.fin_is_admin());

insert into public.fin_cost_centers (code, name, name_my, sort_order) values
  ('SALE',   'Sale',          'အရောင်း',        10),
  ('MERCH',  'Merchandising', 'ပစ္စည်းဝယ်ယူရေး', 20),
  ('WH',     'Warehouse',     'ဂိုဒေါင်',        30),
  ('FIN',    'Finance',       'ငွေစာရင်း',       40),
  ('MKT',    'Marketing',     'ကြော်ငြာ',        50),
  ('ONLINE', 'Online',        'အွန်လိုင်း',       60),
  ('ADMIN',  'Admin',         'ရုံးချုပ်',        70)
on conflict (code) do nothing;

-- Stamp it on the lines, so one expense account can be read per team
alter table public.fin_journal_lines
  add column if not exists cost_center_id uuid references public.fin_cost_centers(id);

alter table public.fin_vouchers
  add column if not exists cost_center_id uuid references public.fin_cost_centers(id);

create index if not exists fin_journal_lines_cost_center_idx
  on public.fin_journal_lines (cost_center_id);

-- =====================================================================
-- 6. Bank accounts are added later, when the client hands over the details
-- =====================================================================
-- 1100 Bank is the parent. Each real account becomes its own child with
-- bank_name / bank_account_no filled in - no code change needed:
--
--   insert into public.fin_accounts
--     (code, name, name_my, type, parent_code, is_bank, bank_name, bank_account_no, sort_order)
--   values ('1101','KBZ Bank - Current','ကေဘီဇက် ဘဏ်','asset','1100',true,'KBZ','xxxx-xxxx',21);

-- =====================================================================
-- 7. What a report needs to find quickly
-- =====================================================================

create or replace view public.fin_setup_health as
select 'delivery partners' as item,
       count(*) filter (where is_active) as configured,
       'Add every partner before COD is settled' as why
from public.fin_delivery_partners
union all
select 'bank accounts',
       (select count(*) from public.fin_accounts
         where is_bank and parent_code = '1100' and is_active),
       'Add one per real bank account'
union all
select 'expense categories',
       (select count(*) from public.fin_expense_categories where is_active),
       'Every expense voucher picks one'
union all
select 'cost centers',
       (select count(*) from public.fin_cost_centers where is_active),
       'Stamped on expenses for per-team reporting';

grant select on public.fin_setup_health to authenticated;
