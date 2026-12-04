import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../config/featureFlags';
import {
  FIXTURE_ACCESS_TOKEN,
  FIXTURE_ALTERNATE_CUSTOMER_ID,
  FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
  FIXTURE_CUSTOMER_ID,
  FIXTURE_ORGANIZATION_ID,
  FIXTURE_PRODUCT_IDS,
  FIXTURE_PRODUCTION_ORGANIZATION_ID,
  FIXTURE_RECEIPT_CLOCK_MS,
  FIXTURE_SUBSCRIPTION_ID,
  FIXTURE_UPSTREAM_SECRETS,
  makeCheckoutResponse,
  makePortalResponse,
  makeSubscriptionEnvelope,
  seedEnabledConfig,
  seedFullSession,
  signPolarRequest,
} from '../polarTestFixtures.test-support';
import { modules } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';

/**
 * Public session operations for Polar subscriptions.
 *
 * Calls public Convex references through real sessions. Only the Polar HTTP boundary is
 * replaced. Each case checks the guard, the wire request, and the stored state.
 */

const SANDBOX_API = 'https://sandbox-api.polar.sh/v1';
const CHECKOUT_URL = `${SANDBOX_API}/checkouts/`;
const PORTAL_URL = `${SANDBOX_API}/customer-sessions/`;

/** Literal expected prices. Kept apart from the production catalog on purpose. */
const EXPECTED_AMOUNTS = { basic: 1000, pro: 2500, business: 5000 } as const;

const APP_ORIGIN = 'https://app.example.test';
const WEBHOOK_PATH = '/webhooks/polar';
const RECEIPT_SECONDS = String(FIXTURE_RECEIPT_CLOCK_MS / 1000);

let t: TestConvex<typeof schema>;
let committedDisablePayments: boolean;
let committedDisableLogin: boolean;

beforeEach(() => {
  t = convexTest(schema, modules);
  committedDisablePayments = featureFlags.disablePayments;
  committedDisableLogin = featureFlags.disableLogin;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXTURE_RECEIPT_CLOCK_MS);
});

afterEach(() => {
  featureFlags.disablePayments = committedDisablePayments;
  featureFlags.disableLogin = committedDisableLogin;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Opens the deployment flag for the current test only. afterEach restores the committed value. */
function openDeployment(): void {
  featureFlags.disablePayments = false;
}

async function seedAnonymousSession(): Promise<SessionId> {
  const sessionId = `anon-${Math.random().toString(36).slice(2)}` as SessionId;
  await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', { type: 'anonymous', name: 'Anon' });
    await ctx.db.insert('sessions', { sessionId, userId, createdAt: Date.now() });
  });
  return sessionId;
}

/** Seeds a full user whose stored email is blank. Such a user cannot start checkout. */
async function seedUserWithoutEmail(): Promise<SessionId> {
  const sessionId = `blank-${Math.random().toString(36).slice(2)}` as SessionId;
  await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      type: 'full',
      name: 'No Email',
      email: '   ',
      accessLevel: 'user',
    });
    await ctx.db.insert('sessions', {
      sessionId,
      userId,
      createdAt: Date.now(),
      authMethod: 'login_code',
    });
  });
  return sessionId;
}

/** Seeds an owned subscription row directly. Used only for guard and portal-ownership setup. */
async function seedSubscriptionRow(
  userId: Id<'users'>,
  overrides: Partial<Doc<'payment_subscriptions'>> = {}
): Promise<Id<'payment_subscriptions'>> {
  return t.run(async (ctx) =>
    ctx.db.insert('payment_subscriptions', {
      provider: 'polar',
      environment: 'sandbox',
      organizationId: FIXTURE_ORGANIZATION_ID,
      userId,
      subscriptionId: FIXTURE_SUBSCRIPTION_ID,
      productId: FIXTURE_PRODUCT_IDS.basic,
      planKey: 'basic',
      customerId: FIXTURE_CUSTOMER_ID,
      providerStatus: 'active',
      status: 'active',
      currentPeriodEnd: Date.parse('2027-01-01T10:00:00.500Z'),
      endedAt: null,
      cancelAtPeriodEnd: false,
      revoked: false,
      priority: 3,
      createdAt: Date.parse('2026-12-01T10:00:00.000Z'),
      updatedAt: FIXTURE_RECEIPT_CLOCK_MS,
      ...overrides,
    })
  );
}

async function rowCounts(): Promise<{ subscriptions: number; receipts: number }> {
  return t.run(async (ctx) => ({
    subscriptions: (await ctx.db.query('payment_subscriptions').collect()).length,
    receipts: (await ctx.db.query('payment_webhookEvents').collect()).length,
  }));
}

// ─── Polar HTTP substitute ───────────────────────────────────────────────────

type Call = { url: string; method: string; headers: Headers; init: RequestInit | undefined };

let calls: Call[];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Replaces the global fetch. Each call is recorded before the handler runs. A URL without a
 * route is recorded and rejected, so a test fails on any unexpected provider request.
 */
function stubPolarFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>
): void {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        init,
      });
      return handler(url, init);
    })
  );
}

/** Rejects one provider request when its supplied deadline signal aborts. */
function stubTimeoutFetch() {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  stubPolarFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Provider request timed out.', 'TimeoutError')),
          { once: true }
        );
        controller.abort();
      })
  );
  return timeout;
}

/** Returns the recorded provider call at an index. Fails the test when no call exists there. */
function callAt(index: number): Call {
  const call = calls[index];
  if (!call) throw new Error(`no provider call was recorded at index ${index}`);
  return call;
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
}

/** Successful checkout route for one plan. Returns the response for the selected plan. */
function checkoutRoute(
  plan: keyof typeof FIXTURE_PRODUCT_IDS,
  mutate: (body: Record<string, unknown>) => Record<string, unknown> = (body) => body
): (url: string) => Response {
  return (url) => {
    if (url !== CHECKOUT_URL) throw new TypeError(`unexpected ${url}`);
    return jsonResponse(
      201,
      mutate(
        makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS[plan],
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS[plan]
        )
      )
    );
  };
}

function portalRoute(
  customerId: string = FIXTURE_CUSTOMER_ID,
  mutate: (body: Record<string, unknown>) => Record<string, unknown> = (body) => body
): (url: string) => Response {
  return (url) => {
    if (url !== PORTAL_URL) throw new TypeError(`unexpected ${url}`);
    return jsonResponse(201, mutate(makePortalResponse(customerId, FIXTURE_ORGANIZATION_ID)));
  };
}

/** Seeds an enabled sandbox configuration and one full user with a usable email. */
async function seedReadyUser(): Promise<{ sessionId: SessionId; userId: Id<'users'> }> {
  openDeployment();
  const admin = await seedFullSession(t, 'system_admin');
  await seedEnabledConfig(t, admin.userId);
  return seedFullSession(t, 'user');
}

// ─── Checkout: success and wire contract ─────────────────────────────────────

describe('createCheckout success', () => {
  test('returns only the hosted URL and writes no billing rows', async () => {
    const { sessionId, userId } = await seedReadyUser();
    stubPolarFetch(checkoutRoute('basic'));
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    const result = await t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' });

    expect(result).toEqual({ url: `https://sandbox-api.polar.sh/fixture-checkout-link` });
    expect(Object.keys(result)).toEqual(['url']);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe(CHECKOUT_URL);
    expect(call?.headers.get('Authorization')).toBe(`Bearer ${FIXTURE_ACCESS_TOKEN}`);
    expect(call?.headers.get('Polar-Version')).toBe('2026-10');
    expect(call?.init?.redirect).toBe('error');
    expect(timeout).toHaveBeenCalledWith(8_000);
    expect(bodyOf(callAt(0))).toEqual({
      products: [FIXTURE_PRODUCT_IDS.basic],
      customer_email: expect.stringContaining('@example.test'),
      external_customer_id: userId,
      metadata: { userId },
      success_url: `${APP_ORIGIN}/app/billing?checkout=returned`,
      return_url: `${APP_ORIGIN}/pricing`,
      allow_trial: false,
      allow_discount_codes: false,
    });
    expect(await rowCounts()).toEqual({ subscriptions: 0, receipts: 0 });
    expect(await t.query(api.payments.getCurrentSubscription, { sessionId })).toBeNull();
  });

  test.each(['basic', 'pro', 'business'] as const)(
    'maps %s to its configured product and sends no other product',
    async (plan) => {
      const { sessionId } = await seedReadyUser();
      stubPolarFetch(checkoutRoute(plan));

      const result = await t.action(api.payments.createCheckout, { sessionId, planKey: plan });

      expect(result).toEqual({ url: 'https://sandbox-api.polar.sh/fixture-checkout-link' });
      expect(bodyOf(callAt(0)).products).toEqual([FIXTURE_PRODUCT_IDS[plan]]);
    }
  );

  test('rejects caller-supplied product or price fields at the function boundary', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(checkoutRoute('basic'));
    const extra = {
      sessionId,
      planKey: 'basic',
      productId: FIXTURE_PRODUCT_IDS.business,
      amount: 1,
    };

    await expect(t.action(api.payments.createCheckout, extra as never)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

// ─── Guards: no provider call before the guard passes ───────────────────────

describe('createCheckout guards', () => {
  test('deployment kill switch on rejects with FEATURE_DISABLED and no provider call', async () => {
    const admin = await seedFullSession(t, 'system_admin');
    await seedEnabledConfig(t, admin.userId);
    const { sessionId } = await seedFullSession(t, 'user');
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    expect(calls).toHaveLength(0);
  });

  test('absent configuration rejects with FEATURE_DISABLED', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'user');
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    expect(calls).toHaveLength(0);
  });

  test('incomplete saved configuration rejects with FEATURE_DISABLED', async () => {
    openDeployment();
    const admin = await seedFullSession(t, 'system_admin');
    await seedEnabledConfig(t, admin.userId, {
      productIds: { ...FIXTURE_PRODUCT_IDS, pro: 'not-a-uuid' },
    });
    const { sessionId } = await seedFullSession(t, 'user');
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    expect(calls).toHaveLength(0);
  });

  test('local admin switch off rejects with FEATURE_DISABLED', async () => {
    openDeployment();
    const admin = await seedFullSession(t, 'system_admin');
    await seedEnabledConfig(t, admin.userId, { enabled: false });
    const { sessionId } = await seedFullSession(t, 'user');
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    expect(calls).toHaveLength(0);
  });

  test('checkout-only login flag rejects with FEATURE_DISABLED', async () => {
    const { sessionId } = await seedReadyUser();
    featureFlags.disableLogin = true;
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    expect(calls).toHaveLength(0);
  });

  test('unknown plan rejects with INVALID_INPUT naming planKey', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'enterprise' })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'planKey' } } });
    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'toString' })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'planKey' } } });
    expect(calls).toHaveLength(0);
  });

  test('anonymous session rejects with FORBIDDEN', async () => {
    await seedReadyUser();
    const anonymous = await seedAnonymousSession();
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId: anonymous, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    expect(calls).toHaveLength(0);
  });

  test('unknown session rejects with NOT_AUTHENTICATED', async () => {
    await seedReadyUser();
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, {
        sessionId: 'no-such-session' as SessionId,
        planKey: 'basic',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
    expect(calls).toHaveLength(0);
  });

  test('full user without a usable email rejects with FORBIDDEN', async () => {
    await seedReadyUser();
    const sessionId = await seedUserWithoutEmail();
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    expect(calls).toHaveLength(0);
  });

  test('known nonterminal subscription rejects with CONFLICT and no provider call', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId, {
      priority: 2,
      status: 'past_due',
      providerStatus: 'past_due',
    });
    stubPolarFetch(checkoutRoute('basic'));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: { code: 'CONFLICT', details: { reason: 'existing_subscription' } },
    });
    expect(calls).toHaveLength(0);
  });
});

// ─── Checkout: state changes during the provider request ────────────────────

describe('createCheckout re-reads eligibility after the provider request', () => {
  test('disabling payments during the request rejects with FEATURE_DISABLED', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(async (url) => {
      await t.run(async (ctx) => {
        const row = await ctx.db.query('payment_providerConfigs').first();
        if (!row) throw new Error('payment configuration row is missing');
        await ctx.db.patch('payment_providerConfigs', row._id, { enabled: false });
      });
      return checkoutRoute('basic')(url);
    });

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
  });

  test('a changed configuration revision during the request rejects with CONFLICT', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(async (url) => {
      await t.run(async (ctx) => {
        const row = await ctx.db.query('payment_providerConfigs').first();
        if (!row) throw new Error('payment configuration row is missing');
        await ctx.db.patch('payment_providerConfigs', row._id, { revision: row.revision + 1 });
      });
      return checkoutRoute('basic')(url);
    });

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
  });

  test('a new nonterminal subscription during the request blocks checkout', async () => {
    const { sessionId, userId } = await seedReadyUser();
    stubPolarFetch(async (url) => {
      await seedSubscriptionRow(userId, {
        subscriptionId: FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
        customerId: FIXTURE_ALTERNATE_CUSTOMER_ID,
      });
      return checkoutRoute('basic')(url);
    });

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: { code: 'CONFLICT', details: { reason: 'existing_subscription' } },
    });
  });

  test('a changed user email during the request rejects with FORBIDDEN', async () => {
    const { sessionId, userId } = await seedReadyUser();
    stubPolarFetch(async (url) => {
      await t.run(async (ctx) => ctx.db.patch('users', userId, { email: '' }));
      return checkoutRoute('basic')(url);
    });

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
  });
});

// ─── Checkout: provider failures and response checks ────────────────────────

/** Each case sends one provider response and names the expected safe error data. */
const CHECKOUT_FAILURES: {
  name: string;
  route: () => Response | Promise<Response>;
  data: Record<string, unknown>;
}[] = [
  {
    name: '401',
    route: () => jsonResponse(401, { detail: 'SENTINEL_provider_body' }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_configuration' } },
  },
  {
    name: '403',
    route: () => jsonResponse(403, {}),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_configuration' } },
  },
  {
    name: '422',
    route: () => jsonResponse(422, {}),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_configuration' } },
  },
  {
    name: '404',
    route: () =>
      jsonResponse(404, {
        detail: 'SENTINEL_provider_body',
        id: FIXTURE_PRODUCT_IDS.basic,
      }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_configuration' } },
  },
  {
    name: '500',
    route: () => jsonResponse(500, {}),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_unavailable' } },
  },
  {
    name: '200 instead of 201',
    route: () =>
      jsonResponse(
        200,
        makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.basic,
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        )
      ),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'invalid JSON',
    route: () => new Response('{not json', { status: 201 }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'organization mismatch',
    route: () =>
      jsonResponse(
        201,
        makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.basic,
          FIXTURE_PRODUCTION_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        )
      ),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'product mismatch',
    route: () =>
      jsonResponse(
        201,
        makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.pro,
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        )
      ),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'amount drift',
    route: () =>
      jsonResponse(
        201,
        makeCheckoutResponse(FIXTURE_PRODUCT_IDS.basic, FIXTURE_ORGANIZATION_ID, 999)
      ),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'currency drift',
    route: () =>
      jsonResponse(201, {
        ...makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.basic,
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        ),
        currency: 'eur',
      }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'interval drift',
    route: () => {
      const body = makeCheckoutResponse(
        FIXTURE_PRODUCT_IDS.basic,
        FIXTURE_ORGANIZATION_ID,
        EXPECTED_AMOUNTS.basic
      );
      (body.product as Record<string, unknown>).recurring_interval = 'year';
      return jsonResponse(201, body);
    },
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'http hosted URL',
    route: () =>
      jsonResponse(201, {
        ...makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.basic,
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        ),
        url: 'http://buy.polar.sh/x',
      }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'userinfo hosted URL',
    route: () =>
      jsonResponse(201, {
        ...makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.basic,
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        ),
        url: 'https://user:pw@polar.sh/x',
      }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
  {
    name: 'lookalike hosted URL',
    route: () =>
      jsonResponse(201, {
        ...makeCheckoutResponse(
          FIXTURE_PRODUCT_IDS.basic,
          FIXTURE_ORGANIZATION_ID,
          EXPECTED_AMOUNTS.basic
        ),
        url: 'https://polar.sh.evil.example/x',
      }),
    data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
  },
];

describe('createCheckout provider failures', () => {
  test('request timeout maps to provider_unavailable without retry', async () => {
    const { sessionId } = await seedReadyUser();
    const timeout = stubTimeoutFetch();

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_unavailable' } },
    });

    expect(timeout).toHaveBeenCalledWith(8_000);
    expect(calls).toHaveLength(1);
  }, 1_500);

  test.each(CHECKOUT_FAILURES)('provider $name maps to a safe error', async ({ route, data }) => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(route);

    const failure = await t
      .action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ data });
    expect(JSON.stringify((failure as { data: unknown }).data)).not.toContain(
      'SENTINEL_provider_body'
    );
    expect(JSON.stringify((failure as { data: unknown }).data)).not.toContain(
      FIXTURE_PRODUCT_IDS.basic
    );
    expect(calls).toHaveLength(1);
  });

  test('network failure maps to provider_unavailable with one attempt', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(() => {
      throw new TypeError('SENTINEL_network_detail');
    });

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_unavailable' } },
    });
    expect(calls).toHaveLength(1);
  });

  test.each([
    ['120', 120_000],
    ['99999999', 3_600_000],
  ])('429 with Retry-After %j reports retryAfterMs %i', async (header, expected) => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(() => new Response('{}', { status: 429, headers: { 'Retry-After': header } }));

    await expect(
      t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: {
        code: 'INTERNAL_ERROR',
        details: { reason: 'provider_rate_limited', retryAfterMs: expected },
      },
    });
  });

  test('429 with a date Retry-After omits retryAfterMs', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(
      () =>
        new Response('{}', {
          status: 429,
          headers: { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' },
        })
    );

    const failure = await t
      .action(api.payments.createCheckout, { sessionId, planKey: 'basic' })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_rate_limited' } },
    });
    expect((failure as { data: { details: object } }).data.details).not.toHaveProperty(
      'retryAfterMs'
    );
  });
});

// ─── Portal ──────────────────────────────────────────────────────────────────

describe('createCustomerSession', () => {
  test('request timeout maps to provider_unavailable without retry', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId);
    const timeout = stubTimeoutFetch();

    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_unavailable' } },
      }
    );

    expect(timeout).toHaveBeenCalledWith(8_000);
    expect(calls).toHaveLength(1);
  }, 1_500);

  test('opens the portal for the owned customer and returns only the URL', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId, {
      priority: 0,
      status: 'expired',
      providerStatus: 'incomplete_expired',
      revoked: true,
    });
    stubPolarFetch(portalRoute());

    const result = await t.action(api.payments.createCustomerSession, { sessionId });

    expect(result).toEqual({ url: 'https://sandbox.polar.sh/fixture-customer-portal' });
    expect(Object.keys(result)).toEqual(['url']);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(PORTAL_URL);
    expect(calls[0]?.headers.get('Authorization')).toBe(`Bearer ${FIXTURE_ACCESS_TOKEN}`);
    expect(calls[0]?.headers.get('Polar-Version')).toBe('2026-10');
    expect(calls[0]?.init?.redirect).toBe('error');
    expect(bodyOf(callAt(0))).toEqual({
      customer_id: FIXTURE_CUSTOMER_ID,
      return_url: `${APP_ORIGIN}/app/billing`,
    });
    expect(JSON.stringify(result)).not.toContain(FIXTURE_UPSTREAM_SECRETS.portalToken);
  });

  test('a user with no linked customer gets billing_customer_missing and no provider call', async () => {
    const { sessionId } = await seedReadyUser();
    stubPolarFetch(portalRoute());

    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'NOT_FOUND', details: { reason: 'billing_customer_missing' } },
      }
    );
    expect(calls).toHaveLength(0);
  });

  test('a customer in another scope is not reachable from this scope', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId, {
      organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID,
      environment: 'production',
    });
    stubPolarFetch(portalRoute());

    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'NOT_FOUND', details: { reason: 'billing_customer_missing' } },
      }
    );
    expect(calls).toHaveLength(0);
  });

  test('anonymous session rejects with FORBIDDEN and no provider call', async () => {
    await seedReadyUser();
    const anonymous = await seedAnonymousSession();
    stubPolarFetch(portalRoute());

    await expect(
      t.action(api.payments.createCustomerSession, { sessionId: anonymous })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    expect(calls).toHaveLength(0);
  });

  test('a portal 404 maps to billing_customer_missing and a 409 maps to CONFLICT', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId);

    stubPolarFetch(() => jsonResponse(404, {}));
    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'NOT_FOUND', details: { reason: 'billing_customer_missing' } },
      }
    );

    stubPolarFetch(() => jsonResponse(409, {}));
    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'CONFLICT' },
      }
    );
  });

  test('a portal customer that differs from the request maps to provider_response', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId);
    stubPolarFetch(portalRoute(FIXTURE_ALTERNATE_CUSTOMER_ID));

    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
      }
    );
  });

  test('a portal URL outside polar.sh maps to provider_response', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId);
    stubPolarFetch(
      portalRoute(FIXTURE_CUSTOMER_ID, (body) => ({
        ...body,
        customer_portal_url: 'https://evil.example/portal',
      }))
    );

    await expect(t.action(api.payments.createCustomerSession, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'INTERNAL_ERROR', details: { reason: 'provider_response' } },
      }
    );
  });
});

// ─── Public reads ────────────────────────────────────────────────────────────

describe('getCurrentSubscription', () => {
  test('returns null when the user has no subscription in scope', async () => {
    const { sessionId } = await seedReadyUser();
    expect(await t.query(api.payments.getCurrentSubscription, { sessionId })).toBeNull();
  });

  test('returns the ranked DTO without provider identifiers', async () => {
    const { sessionId, userId } = await seedReadyUser();
    await seedSubscriptionRow(userId, {
      planKey: 'pro',
      productId: FIXTURE_PRODUCT_IDS.pro,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: Date.parse('2027-01-01T10:00:00.500Z'),
    });

    const dto = await t.query(api.payments.getCurrentSubscription, { sessionId });

    expect(dto).toEqual({
      planKey: 'pro',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.parse('2027-01-01T10:00:00.500Z'),
      endedAt: null,
      cancelAtPeriodEnd: true,
      canStartCheckout: false,
    });
    expect(JSON.stringify(dto)).not.toContain(FIXTURE_SUBSCRIPTION_ID);
    expect(JSON.stringify(dto)).not.toContain(FIXTURE_CUSTOMER_ID);
  });

  test('another session never reads this user row', async () => {
    const owner = await seedReadyUser();
    await seedSubscriptionRow(owner.userId);
    const other = await seedFullSession(t, 'user');

    expect(
      await t.query(api.payments.getCurrentSubscription, { sessionId: other.sessionId })
    ).toBeNull();
  });

  test('unknown session rejects with NOT_AUTHENTICATED', async () => {
    await seedReadyUser();
    await expect(
      t.query(api.payments.getCurrentSubscription, { sessionId: 'no-such-session' as SessionId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
  });

  test('deployment kill switch on rejects with FEATURE_DISABLED', async () => {
    const admin = await seedFullSession(t, 'system_admin');
    await seedEnabledConfig(t, admin.userId);
    const { sessionId } = await seedFullSession(t, 'user');

    await expect(t.query(api.payments.getCurrentSubscription, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'FEATURE_DISABLED' },
      }
    );
  });
});

// ─── Combined proof through the registered route ────────────────────────────

describe('combined subscription proof', () => {
  test('signed delivery through the route changes what the same session reads', async () => {
    const { sessionId, userId } = await seedReadyUser();
    const other = await seedFullSession(t, 'user');
    stubPolarFetch(checkoutRoute('basic'));

    // Checkout writes nothing locally.
    await t.action(api.payments.createCheckout, { sessionId, planKey: 'basic' });
    expect(await rowCounts()).toEqual({ subscriptions: 0, receipts: 0 });

    // The webhook is the only writer. It uses an independently signed raw body.
    const envelope = makeSubscriptionEnvelope({
      type: 'subscription.created',
      externalUserId: userId,
      metadata: { userId },
      createdAt: '2026-12-01T10:00:00.000001Z',
    });
    const init = await signPolarRequest(
      JSON.stringify(envelope),
      'msg_combined_0001',
      RECEIPT_SECONDS
    );
    const response = await t.fetch(WEBHOOK_PATH, init);
    expect(response.status).toBe(204);

    const dto = await t.query(api.payments.getCurrentSubscription, { sessionId });
    expect(dto).toMatchObject({ planKey: 'basic', status: 'active', canStartCheckout: false });
    expect(
      await t.query(api.payments.getCurrentSubscription, { sessionId: other.sessionId })
    ).toBeNull();

    // Replay leaves the state unchanged.
    const replay = await t.fetch(
      WEBHOOK_PATH,
      await signPolarRequest(JSON.stringify(envelope), 'msg_combined_0001', RECEIPT_SECONDS)
    );
    expect(replay.status).toBe(204);
    expect(await rowCounts()).toEqual({ subscriptions: 1, receipts: 1 });

    // An earlier snapshot that asks for cancellation arrives late and is stale.
    const earlier = makeSubscriptionEnvelope({
      type: 'subscription.updated',
      externalUserId: userId,
      metadata: { userId },
      modifiedAt: '2026-12-04T11:57:00.000000Z',
      cancelAtPeriodEnd: true,
    });
    const late = await t.fetch(
      WEBHOOK_PATH,
      await signPolarRequest(JSON.stringify(earlier), 'msg_combined_0002', RECEIPT_SECONDS)
    );
    expect(late.status).toBe(204);
    expect(await t.query(api.payments.getCurrentSubscription, { sessionId })).toMatchObject({
      cancelAtPeriodEnd: false,
    });

    // Portal opens only for the reconciled customer.
    stubPolarFetch(portalRoute());
    expect(await t.action(api.payments.createCustomerSession, { sessionId })).toEqual({
      url: 'https://sandbox.polar.sh/fixture-customer-portal',
    });
    await expect(
      t.action(api.payments.createCustomerSession, { sessionId: other.sessionId })
    ).rejects.toMatchObject({ data: { code: 'NOT_FOUND' } });
    expect(bodyOf(callAt(0)).customer_id).toBe(FIXTURE_CUSTOMER_ID);
  });
});
