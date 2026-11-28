import { db } from './db';
import { CAMPAIGN, env, hasPayments } from './env';
import { confirmTransaction } from './confirm';
import {
  createMonthlyPlan, emailSubscriptionManagementLink, fetchSubscription, listPlanSubscriptions,
  verifyTransaction, type PaystackInvoiceTransaction, type PaystackPlan,
} from './paystack';
import { report } from './report';

export async function getOrCreateMonthlyPlan(units: number): Promise<PaystackPlan> {
  const amountKobo = units * CAMPAIGN.unitPriceKobo;
  const domain = env.paystackSecret.startsWith('sk_test_') ? 'test' : 'live';
  const interval = domain === 'test' ? 'hourly' : 'monthly';
  const { data, error } = await db().from('monthly_plans').select('*').eq('units', units).eq('paystack_domain', domain).maybeSingle();
  if (error) throw new Error(`Could not check monthly plan: ${error.message}`);
  if (data) {
    if (Number(data.amount_kobo) !== amountKobo || data.interval !== interval) throw new Error('The saved recurring plan does not match the current campaign settings.');
    return { id: Number(data.paystack_id), plan_code: data.plan_code, amount: amountKobo, interval };
  }

  const plan = await createMonthlyPlan(units, amountKobo, interval);
  const saved = await db().from('monthly_plans').insert({ units, amount_kobo: amountKobo, paystack_domain: domain, interval, plan_code: plan.plan_code, paystack_id: plan.id });
  if (!saved.error) return plan;
  // Concurrent first checkouts may both create a plan; use the unique winner.
  const winner = await db().from('monthly_plans').select('*').eq('units', units).eq('paystack_domain', domain).maybeSingle();
  if (winner.data) return { id: Number(winner.data.paystack_id), plan_code: winner.data.plan_code, amount: amountKobo, interval };
  throw new Error(`Could not save monthly plan: ${saved.error.message}`);
}

export type MonthlyReconciliation = { plans: number; subscriptions: number; renewals: number; errors: number };

async function recordRenewal(donor: Record<string, any>, plan: Record<string, any>, tx: PaystackInvoiceTransaction) {
  // The transaction comes from the invoice list on a subscription we already
  // matched to this campaign plan and donor. Paystack omits customer email and
  // plan code on these nested invoice transactions, so the parent subscription
  // is the trusted association; the transaction still must match its domain,
  // amount, currency, success status and unique reference.
  if (tx.status !== 'success' || tx.currency !== 'NGN' || (tx.requested_amount ?? tx.amount) !== Number(plan.amount_kobo)) return false;
  if (tx.domain !== plan.paystack_domain || !tx.reference) return false;
  if (tx.reference === donor.initial_reference) return false;

  const { data: existing, error: existingError } = await db().from('contributions').select('status').eq('reference', tx.reference).maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing?.status === 'success') return false;

  const { error: insertError } = await db().from('contributions').upsert({
    reference: tx.reference,
    units: Number(donor.units),
    amount_kobo: Number(donor.amount_kobo),
    currency: 'NGN',
    email: donor.email,
    name: donor.name,
    phone: donor.phone,
    city: donor.city,
    display: donor.display,
    status: 'pending',
  }, { onConflict: 'reference', ignoreDuplicates: true });
  if (insertError) throw new Error(`Could not record recurring payment: ${insertError.message}`);
  const done = await confirmTransaction(tx);
  return Boolean(done?.newlyConfirmed);
}

export async function sendMonthlyManagementLinkForReference(reference: string): Promise<void> {
  try {
    const { data: donor, error } = await db().from('monthly_commitments').select('*').eq('initial_reference', reference).maybeSingle();
    if (error) throw new Error(error.message);
    if (!donor || donor.manage_email_sent_at) return;
    const { data: plan, error: planError } = await db().from('monthly_plans').select('paystack_id, plan_code').eq('plan_code', donor.plan_code).maybeSingle();
    if (planError) throw new Error(planError.message);
    if (!plan) return;
    const subscriptions = await listPlanSubscriptions(Number(plan.paystack_id));
    const sub = subscriptions.data.find(s => s.customer?.email?.toLowerCase() === donor.email.toLowerCase() && s.plan?.plan_code === donor.plan_code);
    if (!sub?.subscription_code) return; // the scheduled poll will retry if Paystack has not created it yet
    const { error: updateError } = await db().from('monthly_commitments').update({
      subscription_code: sub.subscription_code,
      paystack_customer_id: sub.customer.id,
      status: sub.status,
      next_payment_at: sub.next_payment_date,
    }).eq('id', donor.id);
    if (updateError) throw new Error(updateError.message);
    await emailSubscriptionManagementLink(sub.subscription_code);
    const { error: markError } = await db().from('monthly_commitments')
      .update({ manage_email_sent_at: new Date().toISOString() }).eq('id', donor.id).is('manage_email_sent_at', null);
    if (markError) throw new Error(markError.message);
  } catch (e) {
    // Receipt and payment confirmation must not fail if Paystack's management
    // email is temporarily unavailable; the cron retries on its next run.
    await report('payments', 'The Paystack subscription management email could not be sent yet; the next scheduled check will retry it.', e);
  }
}

// Reconcile the invoices attached to subscriptions on this campaign's own
// plans. Paystack's general transaction list omits plan codes on renewal rows,
// so subscription invoices provide the reliable plan-to-transaction link.
// Contribution references are unique and confirmation is idempotent.
export async function reconcileMonthlyCommitments(): Promise<MonthlyReconciliation> {
  const out: MonthlyReconciliation = { plans: 0, subscriptions: 0, renewals: 0, errors: 0 };
  if (!hasPayments()) return out;
  const domain = env.paystackSecret.startsWith('sk_test_') ? 'test' : 'live';
  const { data: plans, error } = await db().from('monthly_plans').select('units, amount_kobo, plan_code, paystack_id, paystack_domain').eq('paystack_domain', domain);
  if (error) throw new Error(`Could not load campaign monthly plans: ${error.message}`);
  if (!plans?.length) return out;
  out.plans = plans.length;

  for (const p of plans) {
    try {
      const firstPage = await listPlanSubscriptions(Number(p.paystack_id));
      const subs = [...firstPage.data];
      for (let page = 2; page <= Math.min(firstPage.meta.pageCount, 10); page++) {
        const next = await listPlanSubscriptions(Number(p.paystack_id), page);
        subs.push(...next.data);
      }
      for (const sub of subs) {
        const email = sub.customer?.email?.toLowerCase();
        if (!email || sub.plan?.plan_code !== p.plan_code) continue;
        const { data: donor, error: findError } = await db().from('monthly_commitments').select('*')
          .eq('plan_code', p.plan_code).eq('email', email).maybeSingle();
        if (findError) throw new Error(findError.message);
        if (!donor) continue;
        out.subscriptions++;
        const { error: updateError } = await db().from('monthly_commitments').update({
          subscription_code: sub.subscription_code,
          paystack_customer_id: sub.customer.id,
          status: sub.status,
          next_payment_at: sub.next_payment_date,
        }).eq('id', donor.id);
        if (updateError) throw new Error(updateError.message);
        if (!donor.manage_email_sent_at && sub.subscription_code) {
          await emailSubscriptionManagementLink(sub.subscription_code);
          const { error: mailMarkError } = await db().from('monthly_commitments')
            .update({ manage_email_sent_at: new Date().toISOString() }).eq('id', donor.id).is('manage_email_sent_at', null);
          if (mailMarkError) throw new Error(mailMarkError.message);
        }

        const details = await fetchSubscription(sub.subscription_code);
        if (details.plan?.plan_code !== p.plan_code || details.customer?.email?.toLowerCase() !== email) continue;
        for (const invoiceTransaction of details.invoices || []) {
          if (await recordRenewal(donor, p, invoiceTransaction)) out.renewals++;
        }
      }
    } catch (e) {
      out.errors++;
      await report('payments', 'A campaign monthly subscription could not be refreshed from Paystack; it will be checked again on the next scheduled run.', e);
    }
  }

  return out;
}
