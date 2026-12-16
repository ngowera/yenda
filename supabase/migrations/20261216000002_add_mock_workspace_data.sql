create table public.products (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 500),
  price numeric(12, 2) not null check (price > 0 and price <= 1000000),
  currency text not null check (currency in ('USD', 'EUR', 'GBP')),
  billing_type text not null default 'one_time' check (billing_type in ('one_time', 'recurring')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.payment_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  product_id uuid,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  slug text not null unique default lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 14)),
  amount numeric(12, 2) not null check (amount > 0 and amount <= 1000000),
  currency text not null check (currency in ('USD', 'EUR', 'GBP')),
  status text not null default 'active' check (status in ('active', 'inactive', 'expired')),
  clicks integer not null default 0 check (clicks >= 0),
  created_at timestamptz not null default now(),
  foreign key (product_id, user_id) references public.products (id, user_id) on delete restrict
);

create table public.connectors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('stripe', 'adyen', 'paypal', 'hyperswitch')),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 100),
  status text not null default 'available' check (status in ('connected', 'available', 'attention')),
  environment text not null default 'test' check (environment = 'test'),
  created_at timestamptz not null default now(),
  unique (user_id, provider)
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_name text not null check (char_length(btrim(customer_name)) between 1 and 120),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  product_name text not null check (char_length(btrim(product_name)) between 1 and 120),
  amount numeric(12, 2) not null check (amount > 0 and amount <= 1000000),
  currency text not null check (currency in ('USD', 'EUR', 'GBP')),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly')),
  status text not null check (status in ('active', 'past_due', 'canceled')),
  next_invoice_at date not null,
  created_at timestamptz not null default now()
);

create table public.invoices (
  id text primary key default ('inv_' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_name text not null check (char_length(btrim(customer_name)) between 1 and 120),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  description text not null check (char_length(btrim(description)) between 1 and 160),
  amount numeric(12, 2) not null check (amount > 0 and amount <= 1000000),
  currency text not null check (currency in ('USD', 'EUR', 'GBP')),
  status text not null check (status in ('paid', 'due', 'overdue')),
  due_date date not null,
  issued_at timestamptz not null default now()
);

create index products_user_created_at_idx on public.products (user_id, created_at desc);
create index payment_links_user_created_at_idx on public.payment_links (user_id, created_at desc);
create index subscriptions_user_created_at_idx on public.subscriptions (user_id, created_at desc);
create index invoices_user_issued_at_idx on public.invoices (user_id, issued_at desc);

alter table public.products enable row level security;
alter table public.products force row level security;
alter table public.payment_links enable row level security;
alter table public.payment_links force row level security;
alter table public.connectors enable row level security;
alter table public.connectors force row level security;
alter table public.subscriptions enable row level security;
alter table public.subscriptions force row level security;
alter table public.invoices enable row level security;
alter table public.invoices force row level security;

revoke all on table public.products, public.payment_links, public.connectors, public.subscriptions, public.invoices from public, anon, authenticated;
grant select, insert on table public.products, public.payment_links, public.subscriptions, public.invoices to authenticated;
grant select, insert, update on table public.connectors to authenticated;

create policy "Users can read their own products" on public.products for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can create their own products" on public.products for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can read their own payment links" on public.payment_links for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can create their own payment links" on public.payment_links for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can read their own connectors" on public.connectors for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can create their own connectors" on public.connectors for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their own connectors" on public.connectors for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can read their own subscriptions" on public.subscriptions for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can create their own subscriptions" on public.subscriptions for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can read their own invoices" on public.invoices for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can create their own invoices" on public.invoices for insert to authenticated with check ((select auth.uid()) = user_id);

create or replace function public.seed_flowpay_demo_data()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_payments integer := 0;
  v_products integer := 0;
  v_links integer := 0;
  v_connectors integer := 0;
  v_subscriptions integer := 0;
  v_invoices integer := 0;
begin
  if v_user_id is null then
    raise exception 'Sign in is required to load demo data';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  if not exists (select 1 from public.payments where user_id = v_user_id) then
    insert into public.payments (user_id, customer_name, customer_email, amount, currency, payment_method, status, created_at) values
      (v_user_id, 'Avery Sample', 'avery@example.com', 128.00, 'USD', 'Visa ···· 4242', 'succeeded', now() - interval '2 hours'),
      (v_user_id, 'Morgan Example', 'morgan@example.com', 84.50, 'USD', 'Mastercard ···· 8210', 'succeeded', now() - interval '5 hours'),
      (v_user_id, 'Taylor Demo', 'taylor@example.com', 245.00, 'USD', 'Apple Pay', 'processing', now() - interval '1 day'),
      (v_user_id, 'Riley Sample', 'riley@example.com', 32.00, 'EUR', 'Visa ···· 4242', 'succeeded', now() - interval '2 days'),
      (v_user_id, 'Casey Example', 'casey@example.com', 64.99, 'USD', 'Link', 'failed', now() - interval '3 days'),
      (v_user_id, 'Jamie Demo', 'jamie@example.com', 185.00, 'USD', 'Visa ···· 4242', 'succeeded', now() - interval '5 days'),
      (v_user_id, 'Quinn Sample', 'quinn@example.com', 57.50, 'GBP', 'Mastercard ···· 8210', 'succeeded', now() - interval '8 days'),
      (v_user_id, 'Parker Example', 'parker@example.com', 96.00, 'USD', 'Apple Pay', 'succeeded', now() - interval '12 days'),
      (v_user_id, 'Dakota Demo', 'dakota@example.com', 49.00, 'USD', 'Link', 'processing', now() - interval '16 days'),
      (v_user_id, 'Reese Sample', 'reese@example.com', 220.00, 'USD', 'Visa ···· 4242', 'succeeded', now() - interval '22 days');
    get diagnostics v_payments = row_count;
  end if;

  if not exists (select 1 from public.products where user_id = v_user_id) then
    insert into public.products (user_id, name, description, price, currency, billing_type) values
      (v_user_id, 'Starter Plan', 'A simple monthly plan for small teams.', 19.00, 'USD', 'recurring'),
      (v_user_id, 'Growth Plan', 'More room for a growing business.', 49.00, 'USD', 'recurring'),
      (v_user_id, 'Annual Membership', 'A yearly membership test product.', 199.00, 'USD', 'recurring'),
      (v_user_id, 'Design Workshop', 'One-time workshop ticket.', 75.00, 'EUR', 'one_time'),
      (v_user_id, 'Digital Toolkit', 'A one-time digital product.', 29.00, 'GBP', 'one_time');
    get diagnostics v_products = row_count;
  end if;

  if not exists (select 1 from public.payment_links where user_id = v_user_id) then
    insert into public.payment_links (user_id, product_id, label, amount, currency)
    select v_user_id, p.id, p.name, p.price, p.currency
    from public.products p where p.user_id = v_user_id order by p.created_at, p.name limit 4;
    get diagnostics v_links = row_count;
  end if;

  if not exists (select 1 from public.connectors where user_id = v_user_id) then
    insert into public.connectors (user_id, provider, display_name, status, environment) values
      (v_user_id, 'stripe', 'Stripe test mode', 'connected', 'test'),
      (v_user_id, 'adyen', 'Adyen test account', 'available', 'test'),
      (v_user_id, 'paypal', 'PayPal sandbox', 'available', 'test'),
      (v_user_id, 'hyperswitch', 'Hyperswitch sandbox', 'attention', 'test');
    get diagnostics v_connectors = row_count;
  end if;

  if not exists (select 1 from public.subscriptions where user_id = v_user_id) then
    insert into public.subscriptions (user_id, customer_name, customer_email, product_name, amount, currency, billing_interval, status, next_invoice_at) values
      (v_user_id, 'Avery Sample', 'avery@example.com', 'Starter Plan', 19.00, 'USD', 'monthly', 'active', current_date + 4),
      (v_user_id, 'Morgan Example', 'morgan@example.com', 'Growth Plan', 49.00, 'USD', 'monthly', 'active', current_date + 9),
      (v_user_id, 'Taylor Demo', 'taylor@example.com', 'Annual Membership', 199.00, 'USD', 'yearly', 'past_due', current_date - 2),
      (v_user_id, 'Jamie Demo', 'jamie@example.com', 'Starter Plan', 19.00, 'USD', 'monthly', 'canceled', current_date - 14);
    get diagnostics v_subscriptions = row_count;
  end if;

  if not exists (select 1 from public.invoices where user_id = v_user_id) then
    insert into public.invoices (user_id, customer_name, customer_email, description, amount, currency, status, due_date, issued_at) values
      (v_user_id, 'Avery Sample', 'avery@example.com', 'Starter Plan · monthly', 19.00, 'USD', 'paid', current_date - 5, now() - interval '12 days'),
      (v_user_id, 'Morgan Example', 'morgan@example.com', 'Growth Plan · monthly', 49.00, 'USD', 'due', current_date + 3, now() - interval '4 days'),
      (v_user_id, 'Taylor Demo', 'taylor@example.com', 'Annual Membership · yearly', 199.00, 'USD', 'overdue', current_date - 2, now() - interval '16 days'),
      (v_user_id, 'Jamie Demo', 'jamie@example.com', 'Design Workshop', 75.00, 'EUR', 'paid', current_date - 9, now() - interval '20 days');
    get diagnostics v_invoices = row_count;
  end if;

  return jsonb_build_object(
    'payments', v_payments,
    'products', v_products,
    'payment_links', v_links,
    'connectors', v_connectors,
    'subscriptions', v_subscriptions,
    'invoices', v_invoices
  );
end;
$$;

revoke all on function public.seed_flowpay_demo_data() from public, anon, authenticated;
grant execute on function public.seed_flowpay_demo_data() to authenticated;
