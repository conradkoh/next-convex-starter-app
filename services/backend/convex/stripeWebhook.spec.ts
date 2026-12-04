import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../config/featureFlags';
import {
  FIXTURE_RECEIPT_CLOCK_MS,
  seedEnabledConfig,
  seedFullSession,
} from '../polarTestFixtures.test-support';
import {
  makeStripeAccount,
  makeStripeEvent,
  makeStripeSubscription,
  signStripePayload,
  STRIPE_FIXTURE_KEYS,
  STRIPE_FIXTURE_PRICE_IDS,
  stubStripeApi,
} from '../stripeTestFixtures.test-support';
import { modules } from '../test.setup';
import { api } from './_generated/api';
import schema from './schema';

const BASE = 'https://api.stripe.com';
const PATH = '/webhooks/stripe';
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

async function configure() {
  const admin = await seedFullSession(t, 'system_admin');
  await seedEnabledConfig(t, admin.userId);
  const saved = await t.mutation(api.system.payments.stripe.updateConfig, {
    sessionId: admin.sessionId,
    expectedRevision: null,
    accountId: 'acct_TestAccount001',
    secretKey: STRIPE_FIXTURE_KEYS.sandbox,
    webhookSecret: `whsec_${'A'.repeat(24)}`,
    appOrigin: 'https://app.example.test',
    priceIds: { ...STRIPE_FIXTURE_PRICE_IDS },
  });
  await t.mutation(api.system.payments.stripe.toggleEnabled, {
    sessionId: admin.sessionId,
    enabled: true,
    expectedRevision: saved.revision,
  });
  const user = await seedFullSession(t, 'user');
  return user.userId;
}

describe('Stripe subscription webhook', () => {
  test('returns 404 when Stripe is unconfigured, disabled or payments are locked', async () => {
    const stub = stubStripeApi({});
    try {
      expect((await t.fetch(PATH, { method: 'POST' })).status).toBe(404);
      await configure();
      featureFlags.disablePayments = true;
      expect((await t.fetch(PATH, { method: 'POST' })).status).toBe(404);
      featureFlags.disablePayments = false;
      await t.run(async (ctx) => {
        const row = await ctx.db
          .query('payment_providerConfigs')
          .withIndex('by_provider', (q) => q.eq('provider', 'stripe'))
          .unique();
        if (!row) throw new Error('Stripe config missing');
        await ctx.db.patch('payment_providerConfigs', row._id, { enabled: false });
      });
      expect((await t.fetch(PATH, { method: 'POST' })).status).toBe(404);
      expect(stub.calls).toHaveLength(0);
    } finally {
      stub.restore();
    }
  });

  test.each([
    ['active', 'active', 3],
    ['trialing', 'trialing', 3],
    ['past_due', 'past_due', 2],
    ['unpaid', 'past_due', 2],
    ['paused', 'incomplete', 2],
    ['incomplete', 'incomplete', 1],
    ['incomplete_expired', 'expired', 0],
    ['canceled', 'canceled', 0],
  ] as const)('maps Stripe %s to %s at priority %i', async (rawStatus, status, priority) => {
    const userId = await configure();
    const subId = `sub_${rawStatus}`;
    const event = makeStripeEvent(
      'customer.subscription.updated',
      makeStripeSubscription({ id: subId, status: rawStatus, metadata: { userId } }),
      { id: `evt_${rawStatus}` }
    );
    const body = JSON.stringify(event);
    const signedHeader = await signStripePayload(
      `whsec_${'A'.repeat(24)}`,
      body,
      Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000)
    );
    const [timestampField, validSignature] = signedHeader.split(',');
    const signature = `${timestampField},v1=${'0'.repeat(64)},${validSignature}`;
    const subscription = makeStripeSubscription({
      id: subId,
      status: rawStatus,
      metadata: { userId },
    });
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/subscriptions/${subId}`]: Response.json(subscription),
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
    });
    try {
      const response = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body,
      });
      expect(response.status).toBe(204);
      const row = await t.run((ctx) =>
        ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('subscriptionId', subId)
          )
          .unique()
      );
      expect(row).toMatchObject({ providerStatus: rawStatus, status, priority });
    } finally {
      stub.restore();
    }
  });

  test('verifies a signed event, reads authoritative state, writes a cursor and deduplicates before HTTP', async () => {
    const userId = await configure();
    const event = makeStripeEvent(
      'customer.subscription.created',
      makeStripeSubscription({ metadata: { userId } })
    );
    const body = JSON.stringify(event);
    const signedHeader = await signStripePayload(
      `whsec_${'A'.repeat(24)}`,
      body,
      Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000)
    );
    const [timestampField, validSignature] = signedHeader.split(',');
    const signature = `${timestampField},v1=${'0'.repeat(64)},${validSignature}`;
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/subscriptions/sub_fixture_001`]: Response.json(
        makeStripeSubscription({ metadata: { userId } })
      ),
      [`GET ${BASE}/v1/account`]: Response.json(makeStripeAccount()),
    });
    try {
      const response = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body,
      });
      expect(response.status).toBe(204);
      expect(stub.calls).toHaveLength(2);
      expect(stub.calls.map((call) => call.url).sort()).toEqual(
        [`${BASE}/v1/account`, `${BASE}/v1/subscriptions/sub_fixture_001`].sort()
      );
      expect(new Set(stub.calls.map((call) => call.signal)).size).toBe(1);
      for (const call of stub.calls) {
        expect(call.redirect).toBe('error');
        expect(call.headers.get('Authorization')).toBe(`Bearer ${STRIPE_FIXTURE_KEYS.sandbox}`);
        expect(call.headers.get('Stripe-Version')).toBe('2026-11-18.endive');
      }
      const state = await t.run(async (ctx) => ({
        subscription: await ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('subscriptionId', 'sub_fixture_001')
          )
          .unique(),
        receipt: await ctx.db
          .query('payment_webhookEvents')
          .withIndex('by_scope_webhook', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('webhookId', 'evt_fixture_001')
          )
          .unique(),
      }));
      expect(state.subscription).toMatchObject({
        userId,
        planKey: 'basic',
        providerStatus: 'active',
        currentPeriodEnd: 1_799_009_000_000,
      });
      expect(state.receipt).toMatchObject({
        outcome: 'accepted',
        cursor: { providerRevisionUs: 1, terminalRank: 0 },
      });
      const replay = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body,
      });
      expect(replay.status).toBe(204);
      expect(stub.calls).toHaveLength(2);
    } finally {
      stub.restore();
    }
  });

  test('rejects invalid signatures and ignores unknown event types without provider reads', async () => {
    await configure();
    const body = JSON.stringify(
      makeStripeEvent('customer.subscription.created', makeStripeSubscription())
    );
    const stub = stubStripeApi({});
    try {
      const bad = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': 't=1796417500,v1=' + '0'.repeat(64) },
        body,
      });
      expect(bad.status).toBe(400);
      const unknownBody = JSON.stringify(makeStripeEvent('invoice.created', {}));
      const unknownSig = await signStripePayload(
        `whsec_${'A'.repeat(24)}`,
        unknownBody,
        Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000)
      );
      const unknown = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': unknownSig },
        body: unknownBody,
      });
      expect(unknown.status).toBe(202);
      expect(stub.calls).toHaveLength(0);
    } finally {
      stub.restore();
    }
  });

  test('rejects malformed signatures, timestamps, payloads and oversized requests before provider reads', async () => {
    const userId = await configure();
    const timestamp = Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000);
    const event = makeStripeEvent(
      'customer.subscription.created',
      makeStripeSubscription({ metadata: { userId } })
    );
    const body = JSON.stringify(event);
    const signature = (value: string) => ({
      method: 'POST',
      headers: { 'stripe-signature': value },
      body,
    });
    const stub = stubStripeApi({});
    try {
      const cases: [string, RequestInit, number][] = [
        ['missing signature', { method: 'POST', body }, 400],
        ['oversized header', signature(`t=${timestamp},v1=${'0'.repeat(4100)}`), 400],
        ['malformed timestamp', signature(`t=nope,v1=${'0'.repeat(64)}`), 400],
        ['malformed signature', signature(`t=${timestamp},v1=nope`), 400],
        ['old timestamp', signature(`t=${timestamp - 301},v1=${'0'.repeat(64)}`), 400],
        ['future timestamp', signature(`t=${timestamp + 301},v1=${'0'.repeat(64)}`), 400],
        [
          'oversized body',
          {
            method: 'POST',
            headers: { 'stripe-signature': `t=${timestamp},v1=${'0'.repeat(64)}` },
            body: 'x'.repeat(256 * 1024 + 1),
          },
          413,
        ],
      ];
      for (const [, init, expected] of cases)
        expect((await t.fetch(PATH, init)).status).toBe(expected);

      const malformedBody = '{';
      const malformedSignature = await signStripePayload(
        `whsec_${'A'.repeat(24)}`,
        malformedBody,
        timestamp
      );
      expect(
        (
          await t.fetch(PATH, {
            method: 'POST',
            headers: { 'stripe-signature': malformedSignature },
            body: malformedBody,
          })
        ).status
      ).toBe(400);
      const wrongSecret = await signStripePayload('whsec_wrong_secret', body, timestamp);
      expect(
        (
          await t.fetch(PATH, {
            method: 'POST',
            headers: { 'stripe-signature': wrongSecret },
            body,
          })
        ).status
      ).toBe(400);
      const wrongVersionBody = JSON.stringify({ ...event, api_version: 'wrong' });
      const wrongVersionSig = await signStripePayload(
        `whsec_${'A'.repeat(24)}`,
        wrongVersionBody,
        timestamp
      );
      expect(
        (
          await t.fetch(PATH, {
            method: 'POST',
            headers: { 'stripe-signature': wrongVersionSig },
            body: wrongVersionBody,
          })
        ).status
      ).toBe(400);
      const wrongModeBody = JSON.stringify({ ...event, livemode: true });
      const wrongModeSig = await signStripePayload(
        `whsec_${'A'.repeat(24)}`,
        wrongModeBody,
        timestamp
      );
      expect(
        (
          await t.fetch(PATH, {
            method: 'POST',
            headers: { 'stripe-signature': wrongModeSig },
            body: wrongModeBody,
          })
        ).status
      ).toBe(400);
      const malformedEventBody = JSON.stringify(
        makeStripeEvent('customer.subscription.created', {
          id: 'wrong',
          customer: 'cus_fixture_001',
        })
      );
      const malformedEventSig = await signStripePayload(
        `whsec_${'A'.repeat(24)}`,
        malformedEventBody,
        timestamp
      );
      expect(
        (
          await t.fetch(PATH, {
            method: 'POST',
            headers: { 'stripe-signature': malformedEventSig },
            body: malformedEventBody,
          })
        ).status
      ).toBe(400);
      expect(stub.calls).toHaveLength(0);
      const acceptedTimestamp = timestamp - 299;
      const acceptedSig = await signStripePayload(
        `whsec_${'A'.repeat(24)}`,
        body,
        acceptedTimestamp
      );
      expect(
        (
          await t.fetch(PATH, {
            method: 'POST',
            headers: { 'stripe-signature': acceptedSig },
            body,
          })
        ).status
      ).toBe(503);
      expect(stub.calls).toHaveLength(2);
    } finally {
      stub.restore();
    }
  });

  test('settles only the exact completed checkout after its subscription exists', async () => {
    const userId = await configure();
    await t.run(async (ctx) => {
      await ctx.db.insert('payment_checkoutAttempts', {
        userId,
        provider: 'stripe',
        environment: 'sandbox',
        organizationId: 'acct_TestAccount001',
        planKey: 'basic',
        catalogId: STRIPE_FIXTURE_PRICE_IDS.basic,
        state: {
          phase: 'issued',
          checkoutId: 'cs_exact_001',
          expiresAt: FIXTURE_RECEIPT_CLOCK_MS + 1_000,
        },
      });
    });
    const session = {
      object: 'checkout.session',
      id: 'cs_exact_001',
      mode: 'subscription',
      subscription: 'sub_fixture_001',
      customer: 'cus_fixture_001',
      client_reference_id: userId,
      metadata: { userId },
    };
    const event = makeStripeEvent('checkout.session.completed', session, {
      id: 'evt_checkout_complete_001',
    });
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
      const response = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body,
      });
      expect(response.status).toBe(204);
      const state = await t.run(async (ctx) => ({
        subscription: await ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('subscriptionId', 'sub_fixture_001')
          )
          .unique(),
        attempt: await ctx.db
          .query('payment_checkoutAttempts')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .unique(),
      }));
      expect(state.subscription).not.toBeNull();
      expect(state.attempt).toBeNull();
    } finally {
      stub.restore();
    }
  });

  test('returns 503 and writes no receipt when the authoritative Stripe read fails', async () => {
    const userId = await configure();
    const event = makeStripeEvent(
      'customer.subscription.updated',
      makeStripeSubscription({ metadata: { userId } }),
      { id: 'evt_provider_failure_001' }
    );
    const body = JSON.stringify(event);
    const signature = await signStripePayload(
      `whsec_${'A'.repeat(24)}`,
      body,
      Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000)
    );
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/subscriptions/sub_fixture_001`]: new Response(null, { status: 503 }),
      [`GET ${BASE}/v1/account`]: Response.json(makeStripeAccount()),
    });
    try {
      const response = await t.fetch(PATH, {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body,
      });
      expect(response.status).toBe(503);
      const stored = await t.run(async (ctx) => ({
        subscription: await ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('subscriptionId', 'sub_fixture_001')
          )
          .unique(),
        receipt: await ctx.db
          .query('payment_webhookEvents')
          .withIndex('by_scope_webhook', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('webhookId', 'evt_provider_failure_001')
          )
          .unique(),
      }));
      expect(stored).toEqual({ subscription: null, receipt: null });
    } finally {
      stub.restore();
    }
  });

  test('records no-op cursors and keeps a definitive terminal subscription sticky', async () => {
    const userId = await configure();
    const subscriptionId = 'sub_fixture_001';
    await t.run(async (ctx) => {
      await ctx.db.insert('payment_subscriptions', {
        provider: 'stripe',
        environment: 'sandbox',
        organizationId: 'acct_TestAccount001',
        userId,
        subscriptionId,
        productId: STRIPE_FIXTURE_PRICE_IDS.basic,
        planKey: 'basic',
        customerId: 'cus_fixture_001',
        providerStatus: 'active',
        status: 'active',
        currentPeriodEnd: 1_799_009_000_000,
        endedAt: null,
        cancelAtPeriodEnd: false,
        revoked: false,
        priority: 3,
        createdAt: 1_796_417_000_000,
        updatedAt: FIXTURE_RECEIPT_CLOCK_MS,
      });
    });
    const activeSnapshot = makeStripeSubscription({ metadata: { userId } });
    const endedSnapshot = makeStripeSubscription({
      status: 'canceled',
      ended_at: 1_799_000_000,
      metadata: { userId },
    });
    const snapshots = [activeSnapshot, endedSnapshot, activeSnapshot];
    let reads = 0;
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/subscriptions/${subscriptionId}`]: () => Response.json(snapshots[reads++]),
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
    });
    const clock = Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000);
    const send = async (id: string, type: string, snapshot: Record<string, unknown>) => {
      const body = JSON.stringify(makeStripeEvent(type, snapshot, { id }));
      const signature = await signStripePayload(`whsec_${'A'.repeat(24)}`, body, clock);
      return t.fetch(PATH, { method: 'POST', headers: { 'stripe-signature': signature }, body });
    };
    try {
      const initial = await t.run((ctx) =>
        ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('subscriptionId', subscriptionId)
          )
          .unique()
      );
      if (!initial) throw new Error('Seeded Stripe subscription is missing');
      const noOp = await send(
        'evt_noop_001',
        'customer.subscription.updated',
        makeStripeSubscription({ id: subscriptionId, metadata: { userId } })
      );
      expect(noOp.status).toBe(204);
      const afterNoOp = await t.run(async (ctx) => ({
        row: await ctx.db.get('payment_subscriptions', initial._id),
        receipt: await ctx.db
          .query('payment_webhookEvents')
          .withIndex('by_scope_webhook', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('webhookId', 'evt_noop_001')
          )
          .unique(),
      }));
      expect(afterNoOp.row?.updatedAt).toBe(FIXTURE_RECEIPT_CLOCK_MS);
      expect(afterNoOp.receipt?.cursor?.providerRevisionUs).toBe(1);

      const canceled = await send(
        'evt_canceled_001',
        'customer.subscription.updated',
        makeStripeSubscription({ id: subscriptionId, metadata: { userId } })
      );
      expect(canceled.status).toBe(204);
      const active = await send(
        'evt_active_after_end_001',
        'customer.subscription.updated',
        makeStripeSubscription({ id: subscriptionId, metadata: { userId } })
      );
      expect(active.status).toBe(204);
      const final = await t.run(async (ctx) => ({
        row: await ctx.db.get('payment_subscriptions', initial._id),
        stale: await ctx.db
          .query('payment_webhookEvents')
          .withIndex('by_scope_webhook', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('webhookId', 'evt_active_after_end_001')
          )
          .unique(),
      }));
      expect(final.row).toMatchObject({
        providerStatus: 'canceled',
        status: 'expired',
        priority: 0,
        revoked: true,
        endedAt: 1_799_000_000_000,
      });
      expect(final.stale?.outcome).toBe('stale');
      expect(final.stale?.cursor).toBeUndefined();
    } finally {
      stub.restore();
    }
  });

  test('fences a slow delivery and reconciles it again from a fresh authoritative read', async () => {
    const userId = await configure();
    let resolveFirst!: () => void;
    let firstStarted!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let readCount = 0;
    const priced = (id: string, amount: number) =>
      makeStripeSubscription({
        id: 'sub_fence_001',
        metadata: { userId },
        items: {
          object: 'list',
          has_more: false,
          data: [
            {
              quantity: 1,
              current_period_end: 1_799_009_000,
              price: {
                id,
                currency: 'usd',
                unit_amount: amount,
                recurring: { interval: 'month', interval_count: 1 },
              },
            },
          ],
        },
      });
    const business = priced(STRIPE_FIXTURE_PRICE_IDS.business, 5000);
    const pro = priced(STRIPE_FIXTURE_PRICE_IDS.pro, 2500);
    const stub = stubStripeApi({
      [`GET ${BASE}/v1/subscriptions/sub_fence_001`]: async () => {
        readCount += 1;
        if (readCount === 1) {
          firstStarted();
          await firstGate;
          return Response.json(pro);
        }
        return Response.json(business);
      },
      [`GET ${BASE}/v1/account`]: () => Response.json(makeStripeAccount()),
    });
    const clock = Math.floor(FIXTURE_RECEIPT_CLOCK_MS / 1000);
    const delivery = async (eventId: string, priceId: string) => {
      const object = makeStripeSubscription({
        id: 'sub_fence_001',
        metadata: { userId },
        items: {
          object: 'list',
          has_more: false,
          data: [
            {
              quantity: 1,
              current_period_end: 1_799_009_000,
              price: {
                id: priceId,
                currency: 'usd',
                unit_amount: priceId === STRIPE_FIXTURE_PRICE_IDS.pro ? 2500 : 5000,
                recurring: { interval: 'month', interval_count: 1 },
              },
            },
          ],
        },
      });
      const body = JSON.stringify(
        makeStripeEvent('customer.subscription.updated', object, { id: eventId })
      );
      const signature = await signStripePayload(`whsec_${'A'.repeat(24)}`, body, clock);
      return t.fetch(PATH, { method: 'POST', headers: { 'stripe-signature': signature }, body });
    };
    try {
      const stalePromise = delivery('evt_slow_001', STRIPE_FIXTURE_PRICE_IDS.pro);
      await started;
      expect((await delivery('evt_fast_001', STRIPE_FIXTURE_PRICE_IDS.business)).status).toBe(204);
      resolveFirst();
      expect((await stalePromise).status).toBe(503);
      expect((await delivery('evt_slow_001', STRIPE_FIXTURE_PRICE_IDS.pro)).status).toBe(204);
      const row = await t.run((ctx) =>
        ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', 'stripe')
              .eq('environment', 'sandbox')
              .eq('organizationId', 'acct_TestAccount001')
              .eq('subscriptionId', 'sub_fence_001')
          )
          .unique()
      );
      expect(row).toMatchObject({
        planKey: 'business',
        productId: STRIPE_FIXTURE_PRICE_IDS.business,
      });
    } finally {
      resolveFirst();
      stub.restore();
    }
  });
});
