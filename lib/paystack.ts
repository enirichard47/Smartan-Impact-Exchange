import crypto from 'node:crypto';
import { env } from './env';

const API = 'https://api.paystack.co';

type PaystackResponse<T> = { status: boolean; message: string; data: T };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.paystackSecret}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });
  const body = (await res.json().catch(() => null)) as PaystackResponse<T> | null;
  if (!res.ok || !body?.status) throw new Error(body?.message || `Paystack request failed (${res.status})`);
  return body.data;
}

async function callPage<T>(path: string): Promise<{ data: T; meta: { pageCount: number } }> {
  const res = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${env.paystackSecret}`, 'Content-Type': 'application/json' },
    cache: 'no-store',
  });
  const body = await res.json().catch(() => null) as (PaystackResponse<T> & { meta?: { pageCount?: number } }) | null;
  if (!res.ok || !body?.status) throw new Error(body?.message || `Paystack request failed (${res.status})`);
  return { data: body.data, meta: { pageCount: body.meta?.pageCount || 1 } };
}

export function initializeTransaction(input: {
  email: string;
  amountKobo: number;
  reference: string;
  callbackUrl: string;
  metadata: Record<string, unknown>;
  planCode?: string;
}) {
  return call<{ authorization_url: string; access_code: string; reference: string }>('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email: input.email,
      ...(input.planCode ? {} : { amount: input.amountKobo }),
      currency: 'NGN',
      reference: input.reference,
      callback_url: input.callbackUrl,
      metadata: input.metadata,
      ...(input.planCode ? { plan: input.planCode } : {}),
      channels: input.planCode ? ['card'] : ['card', 'bank', 'ussd', 'bank_transfer'],
    }),
  });
}

export type PaystackPlan = { id: number; plan_code: string; amount: number; interval: string; name?: string };
export type PaystackSubscription = {
  id: number; subscription_code: string; status: string; amount: number; next_payment_date: string | null;
  customer: { id: number; email: string; customer_code?: string };
  plan: { id: number; plan_code: string; amount: number };
};

export type PaystackInvoiceTransaction = PaystackTransaction & {
  domain?: string;
  customer?: { id?: number; email?: string };
  plan?: { id?: number; plan_code?: string };
};

export type PaystackSubscriptionDetails = PaystackSubscription & {
  invoices?: PaystackInvoiceTransaction[];
  most_recent_invoice?: {
    status?: string; paid?: boolean; amount?: number; paid_at?: string | null;
    transaction?: number | PaystackInvoiceTransaction;
  } | null;
};

export async function createMonthlyPlan(units: number, amountKobo: number, interval: 'hourly' | 'monthly') {
  return call<PaystackPlan>('/plan', { method: 'POST', body: JSON.stringify({
    name: `Smartan House campaign — ${units} bricks ${interval}`, amount: amountKobo, interval, currency: 'NGN',
  }) });
}

export async function listPlanSubscriptions(planId: number, page = 1) {
  const q = new URLSearchParams({ plan: String(planId), perPage: '100', page: String(page) });
  return callPage<PaystackSubscription[]>(`/subscription?${q}`);
}

export async function fetchSubscription(code: string) {
  return call<PaystackSubscriptionDetails>(`/subscription/${encodeURIComponent(code)}`);
}

export async function emailSubscriptionManagementLink(code: string) {
  return call<unknown>(`/subscription/${encodeURIComponent(code)}/manage/email`, { method: 'POST', body: '{}' });
}


export type PaystackTransaction = {
  id: number;
  status: 'success' | 'failed' | 'abandoned' | 'ongoing' | 'pending' | 'reversed' | string;
  reference: string;
  amount: number; // kobo actually charged; includes Paystack's fee when the account passes fees to the customer
  requested_amount?: number; // kobo the site asked for (the donation itself, without any fee)
  fees?: number | null; // Paystack's fee, kobo
  currency: string;
  channel: string;
  paid_at: string | null;
};

export function verifyTransaction(reference: string) {
  return call<PaystackTransaction>(`/transaction/verify/${encodeURIComponent(reference)}`);
}

// Paystack signs each webhook with HMAC-SHA512 of the raw body using the secret key.
export function isValidSignature(rawBody: string, signature: string | null) {
  if (!signature || !env.paystackSecret) return false;
  const expected = crypto.createHmac('sha512', env.paystackSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function newReference() {
  return `SIX-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}
