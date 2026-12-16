# yendapay.afrisoft.space

The app now creates branded merchant pages at `https://yendapay.afrisoft.space/<username>` and payment URLs at `https://yendapay.afrisoft.space/<username>/<payment-link-slug>`. Merchant usernames are unique, saved per signed-in account, and cannot use the app's reserved route names. The merchant page lists only active links; checkout verifies that the link belongs to the username in the URL. For payer-entered links, the customer chooses the amount on the hosted checkout screen.

## GitHub Pages storefront

The repository includes a GitHub Actions workflow at `.github/workflows/pages.yml`. Add the repository variable `SUPABASE_URL` and Actions secret `SUPABASE_PUBLISHABLE_KEY`, select **GitHub Actions** as the Pages source, and push to `main`. The workflow creates a static `env.js` at build time and a `404.html` fallback so public `/<username>` and `/<username>/<link>` routes can load the app. The custom domain serves from `/`, and the Pages build uses that root path so CSS, JavaScript, and runtime configuration load from the correct URLs. Keep `.env` out of GitHub; never publish provider or Supabase service-role secrets.

Add `yendapay.afrisoft.space` as the custom domain in the repository's Pages settings first. Then set the `yendapay` DNS record to a CNAME targeting the GitHub Pages hostname `<owner>.github.io`, and enable HTTPS after GitHub verifies it. DNS changes for the storefront can interrupt the current host while they propagate. The root host serves static files; GitHub Pages does not run backend code or receive webhook POST requests.

After the site is live, add `https://yendapay.afrisoft.space` to the Supabase Auth URL configuration (Site URL and any required redirect allow-list entries) so sign-in and email confirmation return to the custom domain.

For webhooks and branded Edge Function URLs, use a separate `api.yendapay.afrisoft.space` subdomain configured as a Supabase custom domain. Follow the exact DNS verification records shown in Supabase. This keeps the GitHub Pages storefront and Supabase API on separate hostnames.

## Branded API and provider webhook URLs

The root domain serves the static storefront. Do not send provider POST callbacks to the root domain because that host serves the web app, not the webhook handler. To use branded callback URLs, configure `api.yendapay.afrisoft.space` as a Supabase project custom domain:

1. In Supabase project settings, add `api.yendapay.afrisoft.space` under Custom Domains.
2. Add the exact CNAME and TXT verification records Supabase gives you in the DNS panel for `afrisoft.space`, then verify and activate the custom domain in Supabase.
3. In the Supabase dashboard, set the Edge Function secret `YENDA_API_URL=https://api.yendapay.afrisoft.space`, then redeploy `checkout` and `merchant-api`. Until this is set, both functions use the project API URL.
4. Register the POST webhook URLs with the providers:
   - PayPal: `https://api.yendapay.afrisoft.space/functions/v1/checkout?action=paypal-webhook`
   - PayChangu: `https://api.yendapay.afrisoft.space/functions/v1/checkout?action=paychangu-webhook`

The checkout function automatically sends PayChangu's hosted-checkout IPN callback URL in each payment request. The signed provider webhook URL above is separately registered in the PayChangu dashboard. PayPal webhooks are created or reused automatically when a merchant connects PayPal; its callback uses the project API URL until `YENDA_API_URL` is set.

Until that custom API domain is active, continue using the current project callback URLs shown in Developers. The app displays both URLs so provider configuration can continue during DNS setup. Supabase custom domains are configured separately from the static storefront host and may require a paid Supabase add-on.

The URL entered in the Developers **Your webhook endpoints** field is a separate destination: it is a server endpoint where Yenda Pay sends signed merchant events. It does not change the PayPal or PayChangu provider callback URL. GitHub Pages cannot receive these events; enter a backend handler URL you control. If you later provide a handler on Supabase, use its deployed Edge Function URL.

The provider integrations are adapters used for development and testing. The app's payment API and merchant-account data are provider-neutral; an additional mobile-money adapter can be added when its official API credentials and integration documentation are available.
