create table if not exists public.merchant_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique,
  business_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint merchant_profiles_username_format check (username ~ '^[a-z0-9][a-z0-9-]{2,29}$'),
  constraint merchant_profiles_username_reserved check (username not in ('settings','developers','overview','payments','customers','products','payment-links','subscriptions','invoices','connectors','help','auth','api','www'))
);

alter table public.merchant_profiles enable row level security;
alter table public.merchant_profiles force row level security;
revoke all on table public.merchant_profiles from public, anon, authenticated;
grant select on table public.merchant_profiles to authenticated;
create policy "Users read their own merchant profile"
  on public.merchant_profiles for select to authenticated
  using ((select auth.uid()) = user_id);

create index if not exists merchant_profiles_username_idx on public.merchant_profiles(username);

alter table public.payment_links add column if not exists billing_interval text;
alter table public.payment_links add column if not exists provider_plan_id text;
alter table public.payment_links drop constraint if exists payment_links_billing_interval_check;
alter table public.payment_links add constraint payment_links_billing_interval_check
  check (billing_interval is null or billing_interval in ('monthly','yearly'));

alter table public.subscriptions add column if not exists payment_link_id uuid references public.payment_links(id) on delete set null;
alter table public.subscriptions add column if not exists provider text;
alter table public.subscriptions add column if not exists provider_subscription_id text;
alter table public.subscriptions add column if not exists environment text check (environment in ('test','live'));
create unique index if not exists subscriptions_provider_subscription_unique
  on public.subscriptions(provider,provider_subscription_id) where provider_subscription_id is not null;
