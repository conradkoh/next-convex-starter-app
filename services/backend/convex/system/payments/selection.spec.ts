import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../../../config/featureFlags';
import {
  FIXTURE_ACCESS_TOKEN,
  FIXTURE_ORGANIZATION_ID,
  FIXTURE_PRODUCT_IDS,
  FIXTURE_WEBHOOK_SECRET,
  seedFullSession,
} from '../../../polarTestFixtures.test-support';
import {
  makeStripeAccount,
  makeStripeConfigForm,
  makeStripePrice,
  stubStripeFetch,
  STRIPE_FIXTURE_PRICE_IDS,
} from '../../../stripeTestFixtures.test-support';
import { modules } from '../../../test.setup';
import { api } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import schema from '../../schema';

let t: TestConvex<typeof schema>;
let sessionId: SessionId;
let userId: Id<'users'>;
let priorKillSwitch: boolean;
const POLAR_ORG = FIXTURE_ORGANIZATION_ID;

beforeEach(async () => {
  t = convexTest(schema, modules);
  priorKillSwitch = featureFlags.disablePayments;
  featureFlags.disablePayments = false;
  ({ sessionId, userId } = await seedFullSession(t, 'system_admin'));
});
afterEach(() => {
  featureFlags.disablePayments = priorKillSwitch;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedLegacyPolar(enabled = true) {
  return t.run(async (ctx) =>
    ctx.db.insert('payment_providerConfigs', {
      provider: 'polar',
      environment: 'sandbox',
      organizationId: POLAR_ORG,
      appOrigin: 'https://app.example.test',
      accessToken: FIXTURE_ACCESS_TOKEN,
      webhookSecret: FIXTURE_WEBHOOK_SECRET,
      productIds: FIXTURE_PRODUCT_IDS,
      enabled,
      configuredBy: userId,
      configuredAt: 1,
      revision: 1,
    })
  );
}

describe('provider selection', () => {
  test('resolves a complete legacy Polar row without writing a selection', async () => {
    await seedLegacyPolar();
    const selected = await t.query(api.system.payments.selection.getSelection, { sessionId });
    expect(selected.activeProvider).toBe('polar');
    expect(selected.selectionRevision).toBeNull();
    const selectionRows = await t.run(async (ctx) =>
      ctx.db.query('payment_providerSelection').collect()
    );
    expect(selectionRows).toHaveLength(0);
  });

  test('adds provider details only when requested and keeps the legacy key set', async () => {
    await seedLegacyPolar();
    const legacy = await t.query(api.appinfo.get, {});
    expect(Object.keys(legacy).sort()).toEqual(
      [
        'version',
        'googleAuthAvailable',
        'googleAuthDetails',
        'paymentsAvailable',
        'paymentsDetails',
      ].sort()
    );
    const detailed = await t.query(api.appinfo.get, { includeProviderDetails: true });
    expect(detailed.activeProvider).toBe('polar');
    expect(detailed.providers).toEqual({
      polar: { status: 'enabled' },
      stripe: { status: 'unconfigured' },
    });
    expect(JSON.stringify(detailed)).not.toMatch(/acct_|sk_test_|whsec_/);
  });

  test('reports no provider configuration while the payment kill switch is on', async () => {
    featureFlags.disablePayments = true;
    const info = await t.query(api.appinfo.get, { includeProviderDetails: true });
    expect(info.paymentsAvailable).toBe(false);
    expect(info.paymentsDetails).toEqual({ status: 'disabled', killSwitchOn: true });
    expect(info.activeProvider).toBeNull();
    expect(info.providers).toEqual({
      polar: { status: 'unconfigured' },
      stripe: { status: 'unconfigured' },
    });
  });

  test('selects Stripe after enabling it and leaves both provider configs independent', async () => {
    const polarId = await seedLegacyPolar();
    const legacySelection = await t.query(api.system.payments.selection.getSelection, {
      sessionId,
    });
    expect(legacySelection.activeProvider).toBe('polar');
    expect((await t.query(api.appinfo.get, { includeProviderDetails: true })).activeProvider).toBe(
      'polar'
    );
    const stripeSaved = await t.mutation(api.system.payments.stripe.updateConfig, {
      sessionId,
      expectedRevision: null,
      ...makeStripeConfigForm(),
    });
    const afterSave = await t.query(api.system.payments.selection.getSelection, { sessionId });
    expect(afterSave.activeProvider).toBe('polar');
    const base = 'https://api.stripe.com/v1';
    const stub = stubStripeFetch({
      [`${base}/account`]: () => Response.json(makeStripeAccount()),
      [`${base}/prices/${STRIPE_FIXTURE_PRICE_IDS.basic}`]: () =>
        Response.json(makeStripePrice('basic')),
      [`${base}/prices/${STRIPE_FIXTURE_PRICE_IDS.pro}`]: () =>
        Response.json(makeStripePrice('pro')),
      [`${base}/prices/${STRIPE_FIXTURE_PRICE_IDS.business}`]: () =>
        Response.json(makeStripePrice('business')),
    });
    try {
      const tested = await t.action(api.system.payments.stripe.testConfig, {
        sessionId,
        ...makeStripeConfigForm(),
      });
      expect(tested.success).toBe(true);
    } finally {
      stub.restore();
    }
    const stripeEnabled = await t.mutation(api.system.payments.stripe.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: stripeSaved.revision,
    });
    const result = await t.mutation(api.system.payments.selection.setActiveProvider, {
      sessionId,
      provider: 'stripe',
      expectedSelectionRevision: null,
      expectedActiveProvider: 'polar',
      expectedTargetRevision: stripeEnabled.revision,
      confirmed: true,
    });
    expect(result.success).toBe(true);
    const selected = await t.query(api.system.payments.selection.getSelection, { sessionId });
    expect(selected.activeProvider).toBe('stripe');
    expect((await t.query(api.appinfo.get, { includeProviderDetails: true })).activeProvider).toBe(
      'stripe'
    );
    const rows = await t.run(async (ctx) => ctx.db.query('payment_providerConfigs').collect());
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row._id === polarId)?.revision).toBe(1);
  });

  test('rejects unconfirmed and stale selection requests', async () => {
    const stripe = await t.mutation(api.system.payments.stripe.updateConfig, {
      sessionId,
      expectedRevision: null,
      ...makeStripeConfigForm(),
    });
    const enabled = await t.mutation(api.system.payments.stripe.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: stripe.revision,
    });
    await expect(
      t.mutation(api.system.payments.selection.setActiveProvider, {
        sessionId,
        provider: 'stripe',
        expectedSelectionRevision: null,
        expectedActiveProvider: null,
        expectedTargetRevision: enabled.revision,
        confirmed: false,
      })
    ).rejects.toMatchObject({ data: { details: { field: 'activeProvider' } } });
    await expect(
      t.mutation(api.system.payments.selection.setActiveProvider, {
        sessionId,
        provider: 'stripe',
        expectedSelectionRevision: 'stale',
        expectedActiveProvider: null,
        expectedTargetRevision: enabled.revision,
        confirmed: true,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
  });

  test('rejects unready targets and stale target revisions', async () => {
    const stripe = await t.mutation(api.system.payments.stripe.updateConfig, {
      sessionId,
      expectedRevision: null,
      ...makeStripeConfigForm(),
    });
    await expect(
      t.mutation(api.system.payments.selection.setActiveProvider, {
        sessionId,
        provider: 'stripe',
        expectedSelectionRevision: null,
        expectedActiveProvider: null,
        expectedTargetRevision: stripe.revision,
        confirmed: true,
      })
    ).rejects.toMatchObject({ data: { details: { field: 'activeProvider' } } });
    const enabled = await t.mutation(api.system.payments.stripe.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: stripe.revision,
    });
    await expect(
      t.mutation(api.system.payments.selection.setActiveProvider, {
        sessionId,
        provider: 'stripe',
        expectedSelectionRevision: null,
        expectedActiveProvider: null,
        expectedTargetRevision: 'stale-target',
        confirmed: true,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    expect(enabled.revision).not.toBeNull();
  });

  test('checks nonterminal subscriptions through the bounded scope index', async () => {
    await seedLegacyPolar();
    const seededIds = await t.run(async (ctx) => {
      const ids = [];
      for (let index = 0; index < 24; index += 1) {
        ids.push(
          await ctx.db.insert('payment_subscriptions', {
            provider: 'polar',
            environment: 'sandbox',
            organizationId: POLAR_ORG,
            userId,
            subscriptionId: `sub_fixture_${index}`,
            productId: FIXTURE_PRODUCT_IDS.basic,
            planKey: 'basic',
            customerId: 'cus_fixture_001',
            providerStatus: 'active',
            status: 'active',
            currentPeriodEnd: Date.now(),
            endedAt: null,
            cancelAtPeriodEnd: false,
            revoked: false,
            priority: index === 0 ? 1 : 0,
            createdAt: 1,
            updatedAt: 1,
          })
        );
      }
      await ctx.db.insert('payment_subscriptions', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: 'org_OtherScope001',
        userId,
        subscriptionId: 'sub_other_scope',
        productId: FIXTURE_PRODUCT_IDS.basic,
        planKey: 'basic',
        customerId: 'cus_fixture_001',
        providerStatus: 'active',
        status: 'active',
        currentPeriodEnd: Date.now(),
        endedAt: null,
        cancelAtPeriodEnd: false,
        revoked: false,
        priority: 3,
        createdAt: 1,
        updatedAt: 1,
      });
      return ids;
    });
    const active = await t.query(api.system.payments.selection.getSelection, { sessionId });
    expect(active.providers.polar.hasNonterminalSubscriptions).toBe(true);
    await t.run(async (ctx) =>
      ctx.db.patch('payment_subscriptions', seededIds[0], { priority: 0 })
    );
    const terminal = await t.query(api.system.payments.selection.getSelection, { sessionId });
    expect(terminal.providers.polar.hasNonterminalSubscriptions).toBe(false);
  });

  test('writes explicit Polar selection before resetting an implicitly active complete Polar row', async () => {
    const polarId = await seedLegacyPolar();
    const reset = await t.mutation(api.system.payments.polar.resetConfig, {
      sessionId,
      expectedRevision: `${polarId}:1`,
    });
    expect(reset.success).toBe(true);
    const rows = await t.run(async (ctx) => ({
      configs: await ctx.db.query('payment_providerConfigs').collect(),
      selections: await ctx.db.query('payment_providerSelection').collect(),
    }));
    expect(rows.configs).toHaveLength(0);
    expect(rows.selections[0]?.activeProvider).toBe('polar');
  });
});
