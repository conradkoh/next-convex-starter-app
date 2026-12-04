import { PAYMENT_PLAN_KEYS, type NormalizedConfig } from './config';
import type { TestResult } from './polar';
import { PAYMENT_PLANS, type PaymentPlanKey } from '../../config/paymentPlans';

export const STRIPE_API_BASE = 'https://api.stripe.com';
export const STRIPE_VERSION = '2026-11-18.endive';

type StripeResponse = { ok: true; body: unknown } | { ok: false; status: number | null };

async function getStripe(path: string, key: string): Promise<StripeResponse> {
  try {
    const response = await fetch(`${STRIPE_API_BASE}${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_VERSION },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status };
    }
    try {
      return { ok: true, body: await response.json() };
    } catch {
      return { ok: false, status: null };
    }
  } catch {
    return { ok: false, status: null };
  }
}

type StripePrice = {
  id?: unknown;
  livemode?: unknown;
  active?: unknown;
  type?: unknown;
  billing_scheme?: unknown;
  unit_amount?: unknown;
  currency?: unknown;
  recurring?: { interval?: unknown; interval_count?: unknown; usage_type?: unknown };
};

function issue(field: string, message: string): string {
  return `${field}: ${message}`;
}

function statusIssue(status: number | null, field: string, providerLabel = 'Stripe'): string {
  if (status === 401) return issue(field, `${providerLabel} secret key is invalid or expired.`);
  if (status === 403)
    return issue(field, `${providerLabel} secret key does not have access to this resource.`);
  if (status === 404) return issue(field, `${providerLabel} resource was not found.`);
  if (status === 429) return issue(field, `${providerLabel} rate limit reached. Try again later.`);
  return issue(field, `Could not connect to ${providerLabel}. Try again later.`);
}

function validPrice(body: unknown, id: string, environment: string, key: PaymentPlanKey): boolean {
  if (!body || typeof body !== 'object') return false;
  const price = body as StripePrice;
  return (
    price.id === id &&
    price.livemode === (environment === 'production') &&
    price.active === true &&
    price.type === 'recurring' &&
    price.billing_scheme === 'per_unit' &&
    Number.isInteger(price.unit_amount) &&
    price.unit_amount === PAYMENT_PLANS[key].amountCents &&
    price.currency === 'usd' &&
    price.recurring?.interval === 'month' &&
    price.recurring.interval_count === 1 &&
    price.recurring.usage_type === 'licensed'
  );
}

/** Performs read-only account and recurring-price checks. */
export async function testStripeConfig(
  config: Pick<NormalizedConfig, 'environment' | 'organizationId' | 'accessToken' | 'productIds'>
): Promise<TestResult> {
  const account = await getStripe('/v1/account', config.accessToken);
  if (!account.ok) {
    const field = account.status === 404 ? 'accountId' : 'secretKey';
    return {
      success: false,
      message: 'Stripe settings could not be verified.',
      details: { issues: [statusIssue(account.status, field)] },
    };
  }
  if (
    !account.body ||
    typeof account.body !== 'object' ||
    (account.body as { object?: unknown }).object !== 'account' ||
    typeof (account.body as { id?: unknown }).id !== 'string'
  ) {
    return {
      success: false,
      message: 'Stripe settings could not be verified.',
      details: { issues: [statusIssue(null, 'secretKey')] },
    };
  }
  if ((account.body as { id: string }).id !== config.organizationId) {
    return {
      success: false,
      message: 'Stripe settings could not be verified.',
      details: {
        issues: [issue('accountId', 'Stripe account does not match the configured account ID.')],
      },
    };
  }

  const results = await Promise.all(
    PAYMENT_PLAN_KEYS.map(async (key) => ({
      key,
      result: await getStripe(
        `/v1/prices/${encodeURIComponent(config.productIds[key])}`,
        config.accessToken
      ),
    }))
  );
  const issues: string[] = [];
  for (const { key, result } of results) {
    const field = `priceIds.${key}`;
    if (!result.ok) {
      issues.push(statusIssue(result.status, field));
    } else if (
      !result.body ||
      typeof result.body !== 'object' ||
      (result.body as { object?: unknown }).object !== 'price' ||
      typeof (result.body as { id?: unknown }).id !== 'string'
    ) {
      issues.push(statusIssue(null, field));
    } else if (!validPrice(result.body, config.productIds[key], config.environment, key)) {
      issues.push(
        issue(
          field,
          `Stripe ${PAYMENT_PLANS[key].name} price does not match the required monthly USD plan.`
        )
      );
    }
  }
  if (issues.length)
    return {
      success: false,
      message: 'Stripe settings could not be verified.',
      details: { issues },
    };
  return {
    success: true,
    message: 'Stripe settings look correct. Delivery and the customer portal are not tested.',
    details: { issues: [] },
  };
}
