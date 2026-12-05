import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../config/featureFlags';
import {
  FIXTURE_ORGANIZATION_ID,
  FIXTURE_PRODUCT_IDS,
  FIXTURE_RECEIPT_CLOCK_MS,
  seedEnabledConfig,
  seedFullSession,
} from '../polarTestFixtures.test-support';
import {
  makeStripeAccount,
  makeStripeCheckoutSession,
  makeStripeConfigForm,
  makeStripeEvent,
  makeStripePortalSession,
  makeStripeSubscription,
  signStripePayload,
  STRIPE_FIXTURE_PRICE_IDS,
  stubStripeApi,
} from '../stripeTestFixtures.test-support';
import { modules } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';

const BASE = 'https://api.stripe.com';
let t: TestConvex<typeof schema>;
let oldKillSwitch: boolean;

beforeEach(() => {
  t = convexTest(schema, modules);
  oldKillSwitch = featureFlags.disablePayments;
  featureFlags.disablePayments = false;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXTURE_RECEIPT_CLOCK_MS);
});
afterEach(() => {
  featureFlags.disablePayments = oldKillSwitch;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setupStripe(): Promise<{ admin: SessionId; user: SessionId; userId: Id<'users'> }> {
  const admin = await seedFullSession(t, 'system_admin');
  await seedEnabledConfig(t, admin.userId);
  const saved = await t.mutation(api.system.payments.stripe.updateConfig, {
    sessionId: admin.sessionId,
    expectedRevision: null,
    ...makeStripeConfigForm(),
  });
  const enabled = await t.mutation(api.system.payments.stripe.toggleEnabled, {
    sessionId: admin.sessionId,
    enabled: true,
    expectedRevision: saved.revision,
  });
  await t.mutation(api.system.payments.selection.setActiveProvider, {
    sessionId: admin.sessionId,
    provider: 'stripe',
    expectedSelectionRevision: null,
    expectedActiveProvider: 'polar',
    expectedTargetRevision: enabled.revision,
    confirmed: true,
  });
  const user = await seedFullSession(t, 'user');
  return { admin: admin.sessionId, user: user.sessionId, userId: user.userId };
}

async function seedStripeSubscription(userId: Id<'users'>) {
  return t.run((ctx) =>
    ctx.db.insert('payment_subscriptions', {
      provider: 'stripe',
      environment: 'sandbox',
      organizationId: 'acct_TestAccount001',
      userId,
      subscriptionId: 'sub_fixture_001',
      productId: STRIPE_FIXTURE_PRICE_IDS.basic,
      planKey: 'basic',
      customerId: 'cus_fixture_001',
      providerStatus: 'active',
      status: 'active',
      currentPeriodEnd: FIXTURE_RECEIPT_CLOCK_MS + 86_400_000,
      endedAt: null,
      cancelAtPeriodEnd: false,
      revoked: false,
      priority: 3,
      createdAt: FIXTURE_RECEIPT_CLOCK_MS,
      updatedAt: FIXTURE_RECEIPT_CLOCK_MS,
    })
  );
}

describe('provider-neutral payment actions', () => {
  test('keeps Polar billing while a signed Stripe subscription reconciles under the Stripe selection', async () => {
    const { user, userId } = await setupStripe();
    await t.run(async (ctx) => {
      await ctx.db.insert('payment_subscriptions', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: FIXTURE_ORGANIZATION_ID,
        userId,
        subscriptionId: '11111111-1111-4111-8111-111111111111',
        productId: FIXTURE_PRODUCT_IDS.basic,
        planKey: 'basic',
        customerId: '22222222-2222-4222-8222-222222222222',
        providerStatus: 'active',
        status: 'active',
        currentPeriodEnd: FIXTURE_RECEIPT_CLOCK_MS + 86_400_000,
        endedAt: null,
        cancelAtPeriodEnd: false,
        revoked: false,
        priority: 3,
        createdAt: FIXTURE_RECEIPT_CLOCK_MS,
        updatedAt: FIXTURE_RECEIPT_CLOCK_MS,
      });
    });
    const event = makeStripeEvent(
      'customer.subscription.created',
      makeStripeSubscription({ metadata: { userId } }),
      { id: 'evt_provider_switch_001' }
    );
    const body = JSON.stringify(event);
    const signature = await signStripePayload(
      `whsec_${'A'.repeat(24)}`,
      body,
      Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000)
    );
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/subscriptions/sub_fixture_001`]: Response.json(
        makeStripeSubscription({ metadata: { userId } })
      ),
      [`GET ${BASE}/v1/account`]: Response.json(makeStripeAccount()),
    });
    try {
      const response = await t.fetch('/webhooks/stripe', {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body,
      });
      expect(response.status).toBe(204);
      const billing = await t.query(api.payments.getBillingSubscriptions, { sessionId: user });
      expect(billing.cards.map((card) => card.provider).sort()).toEqual(['polar', 'stripe']);
    } finally {
      stub.restore();
    }
  });

  test('creates and resumes Stripe checkout, then opens the owning portal and billing card', async () => {
    const { user, userId } = await setupStripe();
    const checkout = makeStripeCheckoutSession('basic', { client_reference_id: userId });
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
      [`POST ${BASE}/v1/checkout/sessions`]: (call) => {
        const attempt = t.run((ctx) =>
          ctx.db
            .query('payment_checkoutAttempts')
            .withIndex('by_user', (q) => q.eq('userId', userId))
            .unique()
        );
        return attempt.then((row) => {
          expect(call.headers.get('Idempotency-Key')).toBe(row?._id);
          expect(call.body).toEqual({
            mode: 'subscription',
            'line_items[0][price]': STRIPE_FIXTURE_PRICE_IDS.basic,
            'line_items[0][quantity]': '1',
            customer_email: `${user}@example.test`,
            client_reference_id: userId,
            'metadata[userId]': userId,
            'subscription_data[metadata][userId]': userId,
            success_url: 'https://app.example.test/app/billing?checkout=returned',
            cancel_url: 'https://app.example.test/pricing',
            allow_promotion_codes: 'false',
            'adaptive_pricing[enabled]': 'false',
            expires_at: '1796388300',
            'expand[]': 'line_items',
          });
          return Response.json(checkout);
        });
      },
      [`GET ${BASE}/v1/checkout/sessions/cs_fixture_001?expand[]=line_items`]: () =>
        Response.json(checkout),
      [`POST ${BASE}/v1/billing_portal/sessions`]: Response.json(
        makeStripePortalSession('cus_fixture_001')
      ),
    });
    try {
      const first = await t.action(api.payments.createCheckout, {
        sessionId: user,
        planKey: 'basic',
      });
      expect(first.url).toBe('https://checkout.stripe.com/c/pay/cs_fixture_001');
      const attempts = await t.run((ctx) => ctx.db.query('payment_checkoutAttempts').collect());
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.state.phase).toBe('issued');
      expect(JSON.stringify(attempts)).not.toContain('checkout.stripe.com');

      expect(
        await t.action(api.payments.createCheckout, { sessionId: user, planKey: 'basic' })
      ).toEqual(first);
      expect(
        stub.calls.filter(
          (call) => call.method === 'POST' && call.url.endsWith('/checkout/sessions')
        )
      ).toHaveLength(1);

      const subscriptionRef = await seedStripeSubscription(userId);
      const portal = await t.action(api.payments.createCustomerSession, {
        sessionId: user,
        subscriptionRef,
      });
      expect(portal.url).toBe('https://billing.stripe.com/p/session/fixture_001');
      expect(stub.calls.at(-1)?.body).toEqual({
        customer: 'cus_fixture_001',
        return_url: 'https://app.example.test/app/billing',
      });

      const billing = await t.query(api.payments.getBillingSubscriptions, { sessionId: user });
      expect(billing.cards).toHaveLength(1);
      expect(billing.cards[0]).toMatchObject({
        provider: 'stripe',
        subscriptionRef,
        manageAvailable: true,
        canStartCheckout: false,
      });
      expect(JSON.stringify(billing)).not.toMatch(
        /cus_fixture|sub_fixture|acct_Test|example\.test/
      );
      const other = await seedFullSession(t, 'user');
      expect(
        await t.query(api.payments.getBillingSubscriptions, { sessionId: other.sessionId })
      ).toEqual({ cards: [], hasBlockingSubscription: false });
      await t.run(async (ctx) => {
        const config = await ctx.db
          .query('payment_providerConfigs')
          .withIndex('by_provider', (q) => q.eq('provider', 'stripe'))
          .unique();
        if (!config) throw new Error('Stripe config missing');
        await ctx.db.patch('payment_providerConfigs', config._id, { enabled: false });
      });
      expect(
        (await t.query(api.payments.getBillingSubscriptions, { sessionId: user })).cards[0]
          ?.manageAvailable
      ).toBe(false);
    } finally {
      stub.restore();
    }
  });

  test('rejects invalid plans and blocks checkout when another provider owns an active subscription', async () => {
    const { user, userId } = await setupStripe();
    await expect(
      t.action(api.payments.createCheckout, { sessionId: user, planKey: 'wat' })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'planKey' } } });
    await t.run(async (ctx) =>
      ctx.db.insert('payment_subscriptions', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: 'fixture-org-001',
        userId,
        subscriptionId: 'polar_sub_001',
        productId: 'prod_basic_001',
        planKey: 'basic',
        customerId: 'polar_cus_001',
        providerStatus: 'active',
        status: 'active',
        currentPeriodEnd: FIXTURE_RECEIPT_CLOCK_MS + 1000,
        endedAt: null,
        cancelAtPeriodEnd: false,
        revoked: false,
        priority: 3,
        createdAt: FIXTURE_RECEIPT_CLOCK_MS,
        updatedAt: FIXTURE_RECEIPT_CLOCK_MS,
      })
    );
    await expect(
      t.action(api.payments.createCheckout, { sessionId: user, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: { code: 'CONFLICT', details: { reason: 'existing_subscription' } },
    });
    const stripeOwner = await seedFullSession(t, 'user');
    await seedStripeSubscription(stripeOwner.userId);
    await t.run(async (ctx) => {
      const selection = await ctx.db
        .query('payment_providerSelection')
        .withIndex('by_key', (q) => q.eq('key', 'active'))
        .unique();
      if (!selection) throw new Error('Provider selection missing');
      await ctx.db.patch('payment_providerSelection', selection._id, {
        activeProvider: 'polar',
        revision: selection.revision + 1,
      });
    });
    await expect(
      t.action(api.payments.createCheckout, { sessionId: stripeOwner.sessionId, planKey: 'basic' })
    ).rejects.toMatchObject({
      data: { code: 'CONFLICT', details: { reason: 'existing_subscription' } },
    });
  });

  test('retains an issued attempt when provider inspection is pending', async () => {
    const { user, userId } = await setupStripe();
    const checkout = makeStripeCheckoutSession('pro', {
      client_reference_id: userId,
      id: 'cs_pending_001',
    });
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
      [`POST ${BASE}/v1/checkout/sessions`]: Response.json(checkout),
      [`GET ${BASE}/v1/checkout/sessions/cs_pending_001?expand[]=line_items`]: () =>
        Response.json({ ...checkout, status: 'processing' }),
    });
    try {
      await t.action(api.payments.createCheckout, { sessionId: user, planKey: 'pro' });
      await expect(
        t.action(api.payments.createCheckout, { sessionId: user, planKey: 'pro' })
      ).rejects.toMatchObject({
        data: { code: 'CONFLICT', details: { reason: 'checkout_in_progress' } },
      });
      expect(
        (await t.run((ctx) => ctx.db.query('payment_checkoutAttempts').collect()))[0]?.state.phase
      ).toBe('issued');
    } finally {
      stub.restore();
    }
  });

  test.each([404, 500])(
    'retains an issued attempt when Stripe checkout inspection returns %i',
    async (status) => {
      const { user, userId } = await setupStripe();
      const checkout = makeStripeCheckoutSession('pro', {
        client_reference_id: userId,
        id: 'cs_failed_read_001',
      });
      const stub = stubStripeApi({
        [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
        [`POST ${BASE}/v1/checkout/sessions`]: () => Response.json(checkout),
        [`GET ${BASE}/v1/checkout/sessions/cs_failed_read_001?expand[]=line_items`]: () =>
          new Response('unavailable', { status }),
      });
      try {
        await t.action(api.payments.createCheckout, { sessionId: user, planKey: 'pro' });
        await expect(
          t.action(api.payments.createCheckout, { sessionId: user, planKey: 'pro' })
        ).rejects.toMatchObject({
          data: { code: 'CONFLICT', details: { reason: 'checkout_in_progress' } },
        });
        expect(
          (await t.run((ctx) => ctx.db.query('payment_checkoutAttempts').collect()))[0]?.state.phase
        ).toBe('issued');
      } finally {
        stub.restore();
      }
    }
  );

  test('replaces a provider-confirmed expired checkout and creates one new session', async () => {
    const { user, userId } = await setupStripe();
    const oldSession = makeStripeCheckoutSession('pro', {
      client_reference_id: userId,
      id: 'cs_expired_001',
      url: 'https://checkout.stripe.com/c/pay/cs_expired_001',
    });
    const newSession = makeStripeCheckoutSession('pro', {
      client_reference_id: userId,
      id: 'cs_replacement_001',
      url: 'https://checkout.stripe.com/c/pay/cs_replacement_001',
    });
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
      [`POST ${BASE}/v1/checkout/sessions`]: (call) =>
        Response.json(
          call.body['line_items[0][price]'] === STRIPE_FIXTURE_PRICE_IDS.pro &&
            stub.calls.filter((c) => c.method === 'POST').length === 2
            ? newSession
            : oldSession
        ),
      [`GET ${BASE}/v1/checkout/sessions/cs_expired_001?expand[]=line_items`]: () =>
        Response.json({ ...oldSession, status: 'expired' }),
    });
    try {
      const first = await t.action(api.payments.createCheckout, {
        sessionId: user,
        planKey: 'pro',
      });
      expect(first.url).toBe('https://checkout.stripe.com/c/pay/cs_expired_001');
      const second = await t.action(api.payments.createCheckout, {
        sessionId: user,
        planKey: 'pro',
      });
      expect(second.url).toBe('https://checkout.stripe.com/c/pay/cs_replacement_001');
      expect(
        stub.calls.filter(
          (call) => call.method === 'POST' && call.url.endsWith('/checkout/sessions')
        )
      ).toHaveLength(2);
    } finally {
      stub.restore();
    }
  });

  test('serializes simultaneous checkout actions to one provider POST', async () => {
    const { user, userId } = await setupStripe();
    const checkout = makeStripeCheckoutSession('basic', { client_reference_id: userId });
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
      [`POST ${BASE}/v1/checkout/sessions`]: () => Response.json(checkout),
    });
    try {
      const results = await Promise.allSettled([
        t.action(api.payments.createCheckout, { sessionId: user, planKey: 'basic' }),
        t.action(api.payments.createCheckout, { sessionId: user, planKey: 'basic' }),
      ]);
      expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((item) => item.status === 'rejected')).toHaveLength(1);
      expect(stub.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    } finally {
      stub.restore();
    }
  });

  test('keeps a Polar checkout blocking Stripe until Polar confirms it is not payable', async () => {
    const { user, userId } = await setupStripe();
    const checkoutId = '4b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
    await t.run(async (ctx) => {
      await ctx.db.insert('payment_checkoutAttempts', {
        userId,
        provider: 'polar',
        environment: 'sandbox',
        organizationId: FIXTURE_ORGANIZATION_ID,
        planKey: 'basic',
        catalogId: FIXTURE_PRODUCT_IDS.basic,
        state: { phase: 'issued', checkoutId, expiresAt: FIXTURE_RECEIPT_CLOCK_MS - 1000 },
      });
    });
    const calls: string[] = [];
    const previousFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === `https://sandbox-api.polar.sh/v1/checkouts/${checkoutId}`) {
        return Response.json({
          id: checkoutId,
          organization_id: FIXTURE_ORGANIZATION_ID,
          product_id: FIXTURE_PRODUCT_IDS.basic,
          external_customer_id: userId,
          status: 'expired',
          subscription_id: null,
        });
      }
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe('Bearer sk_test_fixture_key_0001');
      if (url === `${BASE}/v1/account`) return Response.json(makeStripeAccount());
      if (url === `${BASE}/v1/checkout/sessions`)
        return Response.json(makeStripeCheckoutSession('basic', { client_reference_id: userId }));
      throw new Error(`Unexpected request ${url}`);
    });
    try {
      const result = await t.action(api.payments.createCheckout, {
        sessionId: user,
        planKey: 'basic',
      });
      expect(result.url).toBe('https://checkout.stripe.com/c/pay/cs_fixture_001');
      expect(calls).toEqual([
        `GET https://sandbox-api.polar.sh/v1/checkouts/${checkoutId}`,
        `GET ${BASE}/v1/account`,
        `POST ${BASE}/v1/checkout/sessions`,
      ]);
      const attempt = await t.run((ctx) =>
        ctx.db
          .query('payment_checkoutAttempts')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .unique()
      );
      expect(attempt?.provider).toBe('stripe');
    } finally {
      vi.stubGlobal('fetch', previousFetch);
    }
  });

  test('rejects anonymous users before provider calls and hides billing when payments are disabled', async () => {
    const { user } = await setupStripe();
    const anonymous = `anonymous-${Math.random()}` as SessionId;
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', { type: 'anonymous', name: 'Anon' });
      await ctx.db.insert('sessions', { sessionId: anonymous, userId, createdAt: Date.now() });
    });
    const stub = stubStripeApi({});
    try {
      await expect(
        t.action(api.payments.createCheckout, { sessionId: anonymous, planKey: 'basic' })
      ).rejects.toMatchObject({
        data: { code: 'FORBIDDEN', details: { reason: 'anonymous_user' } },
      });
      featureFlags.disablePayments = true;
      await expect(
        t.query(api.payments.getBillingSubscriptions, { sessionId: user })
      ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
      expect(stub.calls).toHaveLength(0);
    } finally {
      stub.restore();
    }
  });

  test('rejects a foreign portal reference and detects a config revision change in flight', async () => {
    const { user, userId } = await setupStripe();
    const subscriptionRef = await seedStripeSubscription(userId);
    const foreign = await seedFullSession(t, 'user');
    await expect(
      t.action(api.payments.createCustomerSession, {
        sessionId: foreign.sessionId,
        subscriptionRef,
      })
    ).rejects.toMatchObject({
      data: { code: 'NOT_FOUND', details: { reason: 'billing_customer_missing' } },
    });

    const stub = stubStripeApi({
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
      [`POST ${BASE}/v1/billing_portal/sessions`]: async () => {
        await t.run(async (ctx) => {
          const config = await ctx.db
            .query('payment_providerConfigs')
            .withIndex('by_provider', (q) => q.eq('provider', 'stripe'))
            .unique();
          if (!config) throw new Error('Stripe config missing');
          await ctx.db.patch('payment_providerConfigs', config._id, {
            revision: config.revision + 1,
          });
        });
        return Response.json(makeStripePortalSession('cus_fixture_001'));
      },
    });
    try {
      await expect(
        t.action(api.payments.createCustomerSession, { sessionId: user, subscriptionRef })
      ).rejects.toMatchObject({
        data: { code: 'CONFLICT', details: { reason: 'context_changed' } },
      });
    } finally {
      stub.restore();
    }
  });
});
