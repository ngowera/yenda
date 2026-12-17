create table if not exists public.payment_issues (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('paypal','paychangu')),
  environment text not null check (environment in ('test','live')),
  issue_type text not null check (issue_type in ('reversal','dispute','chargeback')),
  provider_case_id text not null,
  provider_payment_id text,
  payment_id text references public.payments(payment_id) on delete set null,
  status text not null default 'open',
  lifecycle_stage text,
  reason text,
  amount numeric(12,2),
  currency text,
  response_due_at timestamptz,
  provider_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider,environment,provider_case_id)
);
alter table public.payment_issues enable row level security;
alter table public.payment_issues force row level security;
revoke all on public.payment_issues from public,anon,authenticated;
grant select on public.payment_issues to authenticated;
create policy "Users read their own payment issues"
  on public.payment_issues for select to authenticated
  using ((select auth.uid()) = user_id);
create index if not exists payment_issues_user_updated_idx
  on public.payment_issues(user_id,environment,updated_at desc);
create index if not exists payment_issues_payment_idx
  on public.payment_issues(payment_id) where payment_id is not null;
