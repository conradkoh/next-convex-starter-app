// fallow-ignore-file unused-file
import type { PaymentEnvironment } from './modules/payments/config';

export const STRIPE_FIXTURE_ACCOUNT_IDS: Record<PaymentEnvironment, string> = {
  sandbox: 'acct_TestAccount001',
  production: 'acct_LiveAccount002',
};
export const STRIPE_FIXTURE_KEYS: Record<PaymentEnvironment, string> = {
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

/** Sign raw Stripe event bytes independently from the production verifier. */
export async function signStripePayload(
  secret: string,
  bodyString: string,
  timestampSeconds: number
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(`${timestampSeconds}.${bodyString}`)
    )
  );
  return `t=${timestampSeconds},v1=${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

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

export function makeStripeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    object: 'subscription',
    id: 'sub_fixture_001',
    customer: 'cus_fixture_001',
    livemode: false,
    status: 'active',
    created: 1_796_417_000,
    ended_at: null,
    cancel_at_period_end: false,
    metadata: { userId: 'user_fixture_001' },
    items: {
      object: 'list',
      has_more: false,
      data: [
        {
          quantity: 1,
          current_period_end: 1_799_009_000,
          price: {
            id: STRIPE_FIXTURE_PRICE_IDS.basic,
            currency: 'usd',
            unit_amount: 1000,
            recurring: { interval: 'month', interval_count: 1 },
          },
        },
      ],
    },
    ...overrides,
  };
}

export function makeStripeEvent(
  type: string,
  object: Record<string, unknown>,
  overrides: Record<string, unknown> = {}
) {
  return {
    id: 'evt_fixture_001',
    object: 'event',
    type,
    api_version: '2026-11-18.endive',
    created: 1_796_417_500,
    livemode: false,
    data: { object },
    ...overrides,
  };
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

export type StripeApiCall = {
  method: string;
  url: string;
  headers: Headers;
  body: Record<string, string>;
  signal: AbortSignal | null;
  redirect: RequestRedirect | undefined;
};
type StripeApiRoute = Response | ((call: StripeApiCall) => Response | Promise<Response>);

/** Installs a strict request stub keyed by method and URL, with parsed form values. */
export function stubStripeApi(routes: Record<string, StripeApiRoute>): {
  calls: StripeApiCall[];
  restore: () => void;
} {
  const calls: StripeApiCall[] = [];
  const previous = globalThis.fetch;
  // fallow-ignore-next-line complexity
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const body = Object.fromEntries(params.entries());
    const call = {
      method,
      url,
      headers,
      body,
      signal: init?.signal ?? null,
      redirect: init?.redirect,
    };
    calls.push(call);
    if (headers.get('Authorization') !== `Bearer ${STRIPE_FIXTURE_KEYS.sandbox}`)
      throw new Error('Unexpected Stripe authorization.');
    if (headers.get('Stripe-Version') !== '2026-11-18.endive')
      throw new Error('Unexpected Stripe API version.');
    const route = routes[`${method} ${url}`];
    if (!route) throw new Error(`Unexpected Stripe request: ${method} ${url}`);
    return typeof route === 'function' ? route(call) : route;
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = previous;
    },
  };
}

/** Builds a complete Stripe Checkout Session for one literal plan fixture. */
export function makeStripeCheckoutSession(
  key: keyof typeof STRIPE_EXPECTED_AMOUNTS,
  overrides: Record<string, unknown> = {}
) {
  const amount = STRIPE_EXPECTED_AMOUNTS[key];
  return {
    object: 'checkout.session',
    id: 'cs_fixture_001',
    mode: 'subscription',
    livemode: false,
    client_reference_id: 'user_fixture_001',
    url: 'https://checkout.stripe.com/c/pay/cs_fixture_001',
    expires_at: 1_796_417_959,
    status: 'open',
    amount_total: amount,
    amount_subtotal: amount,
    currency: 'usd',
    subscription: null,
    line_items: {
      data: [
        {
          quantity: 1,
          price: {
            id: STRIPE_FIXTURE_PRICE_IDS[key],
            recurring: { interval: 'month', interval_count: 1 },
          },
        },
      ],
    },
    ...overrides,
  };
}

/** Builds a complete Stripe Billing Portal Session fixture. */
export function makeStripePortalSession(
  customerId: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    object: 'billing_portal.session',
    customer: customerId,
    livemode: false,
    url: 'https://billing.stripe.com/p/session/fixture_001',
    ...overrides,
  };
}

/** Installs a strict GET-only fetch substitute and records every request. */
export function stubStripeFetch(routes: Record<string, () => Response>): {
  calls: StripeFetchCall[];
  restore: () => void;
} {
  const calls: StripeFetchCall[] = [];
  const previous = globalThis.fetch;
  // fallow-ignore-next-line complexity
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
