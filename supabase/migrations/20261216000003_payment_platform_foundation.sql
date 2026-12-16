-- Server-backed payment platform foundation. Provider secrets are encrypted in
-- Edge Functions and are never exposed through PostgREST.
alter table public.products
  add column if not exists platform_type text not null default 'website'
    check (platform_type in ('website','android','ios','react_native','desktop','api','other'));

alter table public.payments drop constraint if exists payments_is_test_check;
alter table public.payments drop constraint if exists payments_currency_check;
alter table public.payments add constraint payments_currency_check
  check (currency in ('USD','EUR','GBP','MWK'));
alter table public.payments drop constraint if exists payments_payment_method_check;
alter table public.payments add constraint payments_payment_method_check
  check (payment_method in ('Visa ···· 4242','Mastercard ···· 8210','Apple Pay','Link','PayPal'));
alter table public.payments add column if not exists environment text not null default 'test' check (environment in ('test','live'));
alter table public.payments add column if not exists provider text;
alter table public.payments add column if not exists provider_order_id text;
alter table public.payments add column if not exists provider_capture_id text;
alter table public.payment_links add column if not exists environment text not null default 'test' check (environment in ('test','live'));
create unique index if not exists payments_provider_capture_unique
  on public.payments(provider, provider_capture_id) where provider_capture_id is not null;

create table if not exists public.developer_apps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  platform_type text not null check (platform_type in ('website','android','ios','react_native','desktop','api','other')),
  description text not null default '' check (char_length(description) <= 500),
  created_at timestamptz not null default now(),
  unique (id,user_id)
);

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  app_id uuid not null,
  environment text not null check (environment in ('test','live')),
  key_type text not null check (key_type in ('publishable','secret')),
  key_prefix text not null,
  key_hash text not null unique,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  foreign key (app_id,user_id) references public.developer_apps(id,user_id) on delete cascade
);

create table if not exists public.provider_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('paypal')),
  environment text not null check (environment in ('test','live')),
  client_id text not null,
  client_secret_vault_id uuid not null,
  webhook_id text,
  connected_at timestamptz not null default now(),
  unique(user_id,provider,environment)
);

create table if not exists public.checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  payment_link_id uuid references public.payment_links(id) on delete set null,
  provider text not null check (provider in ('paypal')),
  environment text not null check (environment in ('test','live')),
  provider_order_id text unique,
  status text not null default 'created' check (status in ('created','approved','completed','failed','cancelled')),
  customer_name text,
  customer_email text,
  amount numeric(12,2) not null check (amount > 0 and amount <= 1000000),
  currency text not null check (currency in ('USD','EUR','GBP')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null check (url ~ '^https://'),
  signing_secret_vault_id uuid not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid not null references public.webhook_endpoints(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id text not null,
  event_type text not null,
  payload jsonb not null,
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_status_code integer,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique(endpoint_id,event_id)
);

create table if not exists public.webhook_events (
  provider text not null,
  provider_event_id text not null,
  event_type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  primary key(provider,provider_event_id)
);

-- Only backend service-role clients may move secrets in/out of Supabase Vault.
create or replace function public.yenda_store_secret(p_secret text, p_name text)
returns uuid language sql security definer set search_path = '' as $$
  select vault.create_secret(p_secret, p_name, 'Yenda Pay server-managed credential')
$$;
create or replace function public.yenda_read_secret(p_id uuid)
returns text language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where id = p_id
$$;
revoke all on function public.yenda_store_secret(text,text) from public, anon, authenticated;
revoke all on function public.yenda_read_secret(uuid) from public, anon, authenticated;
grant execute on function public.yenda_store_secret(text,text) to service_role;
grant execute on function public.yenda_read_secret(uuid) to service_role;

do $$ declare t text; begin
  foreach t in array array['developer_apps','api_keys','provider_accounts','checkout_sessions','webhook_endpoints','webhook_deliveries','webhook_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $$;

grant select on public.developer_apps to authenticated;
grant select on public.api_keys to authenticated;
grant select on public.checkout_sessions to authenticated;
grant select on public.webhook_endpoints to authenticated;
grant select on public.webhook_deliveries to authenticated;
create policy "Users read own developer apps" on public.developer_apps for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users read own API key metadata" on public.api_keys for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users read own checkout sessions" on public.checkout_sessions for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users read own webhook endpoints" on public.webhook_endpoints for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users read own webhook deliveries" on public.webhook_deliveries for select to authenticated using ((select auth.uid()) = user_id);

create index if not exists developer_apps_user_created_idx on public.developer_apps(user_id,created_at desc);
create index if not exists api_keys_user_app_idx on public.api_keys(user_id,app_id,created_at desc);
create index if not exists checkout_sessions_user_created_idx on public.checkout_sessions(user_id,created_at desc);
create index if not exists webhook_deliveries_retry_idx on public.webhook_deliveries(next_attempt_at) where delivered_at is null;
