// Server-side configuration. Values come from environment variables
// (see .env.example). Nothing here is ever sent to the browser.

export const CAMPAIGN = {
  id: 'SH-2026-001',
  targetKobo: 1_000_000_000 * 100, // ₦1,000,000,000
  unitPriceKobo: 10_000 * 100, // ₦10,000 = 1 Impact Unit = 1 brick (also the minimum)
  maxUnits: 100_000, // the whole target in one go
  receiptPrefix: 'SIX-2026', // receipt numbers read SIX-2026-000123
};

export const env = {
  // SITE_URL is server-only (no NEXT_PUBLIC_ prefix); the page receives it from the server.
  // On Vercel it falls back to the project's production domain if SITE_URL is not set.
  siteUrl: (
    process.env.SITE_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')
    || 'http://localhost:3000'
  ).replace(/\/$/, ''),
  // The address used in emails, which donors open long after the payment and on other devices.
  // It must never be localhost (e.g. a receipt sent while testing on a computer), so it falls
  // back to the public campaign address. PUBLIC_SITE_URL can override that address.
  get emailSiteUrl() {
    const local = /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(this.siteUrl);
    return (local ? process.env.PUBLIC_SITE_URL || 'https://exchange.smartanhouse.org' : this.siteUrl).replace(/\/$/, '');
  },
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  paystackSecret: process.env.PAYSTACK_SECRET_KEY || '',
  // Test charges must use an explicitly isolated Supabase project. This avoids
  // test contributions being written into the live campaign ledger by mistake.
  paystackTestDatabaseIsolated: process.env.PAYSTACK_TEST_DATABASE_ISOLATED === 'true',
  // receipt emails go through Brevo (transactional email)
  brevoKey: process.env.BREVO_API_KEY || '',
  receiptFrom: process.env.RECEIPT_FROM || '',   // 'Smartan House <builders@smartanhouse.org>', a sender verified in Brevo
  replyTo: process.env.RECEIPT_REPLY_TO || '',   // optional: where donors' replies go, e.g. an inbox someone reads
  // Vercel sends this with its scheduled (cron) calls; nobody else can run the daily job
  cronSecret: process.env.CRON_SECRET || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminSecret: process.env.ADMIN_SESSION_SECRET || '',
};

export const hasDatabase = () => Boolean(env.supabaseUrl && env.supabaseServiceKey);
export const testPaymentsNeedIsolatedDatabase = () => env.paystackSecret.startsWith('sk_test_') && !env.paystackTestDatabaseIsolated;
export const hasPayments = () => Boolean(env.paystackSecret) && hasDatabase()
  && !testPaymentsNeedIsolatedDatabase();
export const hasEmail = () => Boolean(env.brevoKey && env.receiptFrom);
