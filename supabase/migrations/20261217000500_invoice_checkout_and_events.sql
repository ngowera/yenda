-- Link merchant invoices to hosted checkout and provider-confirmed payments.
alter table public.payment_links
  add column if not exists invoice_id text references public.invoices(id) on delete set null;
create unique index if not exists payment_links_invoice_unique
  on public.payment_links(invoice_id) where invoice_id is not null;

alter table public.invoices
  add column if not exists payment_id text references public.payments(payment_id) on delete set null,
  add column if not exists provider_payment_id text,
  add column if not exists paid_at timestamptz;

create unique index if not exists invoices_provider_payment_unique
  on public.invoices(provider_payment_id) where provider_payment_id is not null;
