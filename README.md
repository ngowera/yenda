# Yenda Pay Payments Dashboard

Yenda Pay is a responsive dashboard backed by the Supabase **Payments** project. It supports per-account sign-in, a private test-payment ledger, a sample workspace (products, payment links, connectors, subscriptions, and invoices), account-scoped summaries, payment search and filters, CSV export, and saved business-profile and notification preferences.

## Start the app

Use Node.js 20 or later. The local server reads `.env` and sends only the Supabase project URL and publishable key to the browser.

```sh
npm start
```

Open <http://127.0.0.1:4173>. Create an account or sign in with email and password. If email confirmation is enabled in Supabase Auth, confirm the email before signing in.

## Supabase configuration

The root `.env` contains `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. It is ignored by Git. `.env.example` documents the required names. The browser SDK is pinned to `@supabase/supabase-js` 2.120.1.

The app uses the current publishable key (`sb_publishable_…`) instead of the legacy `anon` key. It is meant for client use and does not grant data access on its own. Never add a Supabase secret or service-role key to `.env` or browser code.

The migrations in `supabase/migrations/` were applied to the Payments project. All workspace tables have forced row-level security and ownership policies. Anonymous access is revoked. Payments and invoices/subscriptions are read-only after creation; connectors can only be changed by their owner. On first sign-in, an invoker-rights database function adds sample records to the signed-in user's empty tables. It is idempotent per table and runs as that user under RLS.

## Payment processing scope

Merchant records, products, payment links, API keys, and webhook destinations are account-scoped in Supabase. Payment links use hosted checkout through the configured provider adapters. PayPal and PayChangu are temporary testing adapters; additional providers need their official server APIs and credentials. The Yenda Pay API secret belongs on the merchant's server, never in browser or mobile app code. Payment-provider callbacks are separate from the merchant webhook destination URL in Developers.

The GitHub Pages site is only the static dashboard and storefront. Supabase Edge Functions remain the backend for authentication, checkout, provider callbacks, and webhook delivery. GitHub Pages cannot run server code or receive webhook POSTs.

## GitHub Pages deployment

The repository includes `.github/workflows/pages.yml` and a `CNAME` for `yendapay.afrisoft.space`. In GitHub repository settings, add Actions variable `SUPABASE_URL` and secret `SUPABASE_PUBLISHABLE_KEY`, set Pages to use GitHub Actions, and push this project to the `main` branch. The project Pages URL uses `/yenda` by default; when switching to the custom domain, set the Actions variable `PAGES_BASE_PATH` to `/` and redeploy. The workflow builds the public browser config from those repository settings; do not commit `.env` or provider secrets.

Before changing DNS, add `yendapay.afrisoft.space` as the Pages custom domain in repository settings. Then configure its DNS CNAME to the repository owner's `<owner>.github.io` hostname and enable HTTPS after GitHub verifies the record. This moves the storefront hostname to GitHub Pages. Configure `api.yendapay.afrisoft.space` separately as a Supabase custom domain if you want branded Edge Function callback URLs. See [DOMAIN_SETUP.md](DOMAIN_SETUP.md) for the DNS split and webhook notes.
