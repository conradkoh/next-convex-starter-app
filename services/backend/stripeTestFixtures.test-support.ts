import type { StripeEnvironment } from './config/paymentProviders';

export const STRIPE_FIXTURE_ACCOUNT_IDS: Record<StripeEnvironment, string> = {
  sandbox: 'acct_TestAccount001',
  production: 'acct_LiveAccount002',
};
export const STRIPE_FIXTURE_KEYS: Record<StripeEnvironment, string> = {
  sandbox: 'sk_test_fixture_key_0001',
  production: 'sk_live_fixture_key_0002',
};
export const STRIPE_FIXTURE_WEBHOOK_SECRET = `whsec_${'A'.repeat(24)}`;
export const STRIPE_FIXTURE_PRICE_IDS = {
  basic: 'price_Basic001',
  pro: 'price_Pro002',
  business: 'price_Business003',
} as const;
export const STRIPE_FIXTURE_APP_ORIGIN = 'https://app.example.test';
export const STRIPE_EXPECTED_AMOUNTS = { basic: 1000, pro: 2500, business: 5000 } as const;

export function makeStripeConfigForm(overrides: Record<string, unknown> = {}) {
  return {
    accountId: STRIPE_FIXTURE_ACCOUNT_IDS.sandbox,
    secretKey: STRIPE_FIXTURE_KEYS.sandbox,
    webhookSecret: STRIPE_FIXTURE_WEBHOOK_SECRET,
    appOrigin: STRIPE_FIXTURE_APP_ORIGIN,
    priceIds: { ...STRIPE_FIXTURE_PRICE_IDS },
    ...overrides,
  };
}

export function makeStripeAccount(id = STRIPE_FIXTURE_ACCOUNT_IDS.sandbox) {
  return { object: 'account', id };
}
export function makeStripePrice(
  key: keyof typeof STRIPE_EXPECTED_AMOUNTS,
  overrides: Record<string, unknown> = {}
) {
  return {
    object: 'price',
    id: STRIPE_FIXTURE_PRICE_IDS[key],
    livemode: false,
    active: true,
    type: 'recurring',
    billing_scheme: 'per_unit',
    unit_amount: STRIPE_EXPECTED_AMOUNTS[key],
    currency: 'usd',
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    ...overrides,
  };
}

export type StripeFetchCall = {
  url: string;
  method: string;
  authorization: string | null;
  stripeVersion: string | null;
};

/** Installs a strict GET-only fetch substitute and records every request. */
export function stubStripeFetch(routes: Record<string, () => Response>): {
  calls: StripeFetchCall[];
  restore: () => void;
} {
  const calls: StripeFetchCall[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization'),
      stripeVersion: headers.get('Stripe-Version'),
    });
    if ((init?.method ?? 'GET') !== 'GET') throw new Error('Unexpected non-GET Stripe request.');
    if (headers.get('Authorization') !== `Bearer ${STRIPE_FIXTURE_KEYS.sandbox}`)
      throw new Error('Unexpected Stripe authorization.');
    if (headers.get('Stripe-Version') !== '2026-11-18.endive')
      throw new Error('Unexpected Stripe API version.');
    const route = routes[url];
    if (!route) throw new Error('Unexpected Stripe request URL.');
    return route();
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = previous;
    },
  };
}
