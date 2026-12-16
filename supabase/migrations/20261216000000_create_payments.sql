-- Test payment ledger. This app records test entries only and does not process money.
create table public.payments (
  payment_id text primary key default ('pay_' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_name text not null check (char_length(btrim(customer_name)) between 1 and 120),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  amount numeric(12, 2) not null check (amount > 0 and amount <= 1000000),
  currency text not null check (currency in ('USD', 'EUR', 'GBP')),
  payment_method text not null check (payment_method in ('Visa ···· 4242', 'Mastercard ···· 8210', 'Apple Pay', 'Link')),
  status text not null default 'succeeded' check (status in ('succeeded', 'processing', 'failed')),
  is_test boolean not null default true check (is_test),
  created_at timestamptz not null default now()
);

create index payments_user_created_at_idx on public.payments (user_id, created_at desc);
alter table public.payments enable row level security;
alter table public.payments force row level security;

revoke all on table public.payments from public, anon, authenticated;
grant select, insert on table public.payments to authenticated;

create policy "Users can read only their own test payments"
  on public.payments for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create only their own test payments"
  on public.payments for insert to authenticated
  with check ((select auth.uid()) = user_id and is_test);
