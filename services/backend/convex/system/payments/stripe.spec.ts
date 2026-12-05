import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../../../config/featureFlags';
import { seedFullSession } from '../../../polarTestFixtures.test-support';
import {
  makeStripeAccount,
  makeStripeConfigForm,
  makeStripePrice,
  stubStripeFetch,
  STRIPE_FIXTURE_ACCOUNT_IDS,
  STRIPE_FIXTURE_PRICE_IDS,
} from '../../../stripeTestFixtures.test-support';
import { modules } from '../../../test.setup';
import { api } from '../../_generated/api';
import schema from '../../schema';

const BASE = 'https://api.stripe.com/v1';
const planKeys = ['basic', 'pro', 'business'] as const;
let t: TestConvex<typeof schema>;
let sessionId: SessionId;
let priorKillSwitch: boolean;

beforeEach(async () => {
  t = convexTest(schema, modules);
  priorKillSwitch = featureFlags.disablePayments;
  featureFlags.disablePayments = false;
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site');
  ({ sessionId } = await seedFullSession(t, 'system_admin'));
});
afterEach(() => {
  featureFlags.disablePayments = priorKillSwitch;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function save(
  overrides: Record<string, unknown> = {},
  expectedRevision: string | null = null
) {
  return t.mutation(api.system.payments.stripe.updateConfig, {
    sessionId,
    expectedRevision,
    ...makeStripeConfigForm(overrides),
  });
}

async function getRows() {
  return t.run(async (ctx) => ({
    configs: await ctx.db.query('payment_providerConfigs').collect(),
    selections: await ctx.db.query('payment_providerSelection').collect(),
  }));
}

describe('Stripe admin configuration', () => {
  test('saves disabled, preserves price case, keeps secrets private, and resets only Stripe', async () => {
    const saved = await save();
    expect(saved.success).toBe(true);
    const config = await t.query(api.system.payments.stripe.getConfig, { sessionId });
    expect(config.config).toMatchObject({
      provider: 'stripe',
      enabled: false,
      accountId: STRIPE_FIXTURE_ACCOUNT_IDS.sandbox,
      priceIds: STRIPE_FIXTURE_PRICE_IDS,
      hasSecretKey: true,
    });
    expect(JSON.stringify(config)).not.toContain('sk_test_');
    expect(JSON.stringify(config)).not.toContain('whsec_');
    expect((await getRows()).selections).toHaveLength(0);
    const enabled = await t.mutation(api.system.payments.stripe.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: saved.revision,
    });
    expect(enabled.message).toBe('Payments enabled.');
    const polarId = await t.run(async (ctx) => {
      const actor = await ctx.db.query('users').first();
      if (!actor) throw new Error('Expected a seeded system administrator.');
      return ctx.db.insert('payment_providerConfigs', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: '3c9d7a10-8e2f-4b61-9d0c-7a5e1f2b3c44',
        appOrigin: 'https://app.example.test',
        accessToken: 'polar_oat_fixture_token_0001',
        webhookSecret: `whsec_${'A'.repeat(44)}`,
        productIds: {
          basic: '0e8a3c2f-5d4b-4a6e-9f1c-2b7d8e9f0a11',
          pro: '1f9b4d3e-6c5a-4b7f-8a2d-3c8e9f0b1c22',
          business: '2a0c5e4f-7d6b-4c80-9b3e-4d9f0a1c2d33',
        },
        enabled: true,
        configuredBy: actor._id,
        configuredAt: 1,
        revision: 1,
      });
    });
    const stripe = await t.run(async (ctx) =>
      ctx.db
        .query('payment_providerConfigs')
        .withIndex('by_provider', (q) => q.eq('provider', 'stripe'))
        .unique()
    );
    if (!stripe) throw new Error('Expected a saved Stripe config.');
    await t.mutation(api.system.payments.stripe.resetConfig, {
      sessionId,
      expectedRevision: `${stripe._id}:${stripe.revision}`,
    });
    const rows = await getRows();
    expect(rows.configs.map((row) => row._id)).toEqual([polarId]);
  });

  test('reports first invalid field in contract order and rejects stale revisions', async () => {
    await expect(
      save({
        accountId: 'bad',
        secretKey: 'bad',
        webhookSecret: 'bad',
        appOrigin: 'bad',
        priceIds: { basic: 'bad', pro: 'bad', business: 'bad' },
      })
    ).rejects.toMatchObject({ data: { details: { field: 'accountId' } } });
    const first = await save();
    await expect(save({}, null)).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    await expect(
      t.mutation(api.system.payments.stripe.toggleEnabled, {
        sessionId,
        enabled: true,
        expectedRevision: `${first.revision}-old`,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
  });

  test('falls back to saved same-account credentials and rejects an enabled scope change', async () => {
    const first = await save();
    const saved = await t.run(async (ctx) => ctx.db.query('payment_providerConfigs').first());
    const next = await save(
      { secretKey: '', webhookSecret: '', accountId: STRIPE_FIXTURE_ACCOUNT_IDS.sandbox },
      first.revision
    );
    expect(next.message).toBe('Payment settings are unchanged.');
    const enabled = await t.mutation(api.system.payments.stripe.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: next.revision,
    });
    await expect(
      save({ accountId: 'acct_AnotherAccount3' }, enabled.revision)
    ).rejects.toMatchObject({ data: { details: { field: 'accountId' } } });
    expect(saved?.organizationId).toBe(STRIPE_FIXTURE_ACCOUNT_IDS.sandbox);
  });

  test('names the later duplicate price field and does not reuse a saved key for invalid nonblank input', async () => {
    const first = await save();
    await expect(
      save(
        {
          priceIds: {
            basic: STRIPE_FIXTURE_PRICE_IDS.basic,
            pro: STRIPE_FIXTURE_PRICE_IDS.basic,
            business: STRIPE_FIXTURE_PRICE_IDS.business,
          },
        },
        first.revision
      )
    ).rejects.toMatchObject({ data: { details: { field: 'priceIds.pro' } } });
    const result = await t.action(api.system.payments.stripe.testConfig, {
      sessionId,
      ...makeStripeConfigForm({ secretKey: 'not-a-stripe-key', webhookSecret: '' }),
    });
    expect(result.details.issues[0]).toMatch(/^secretKey:/);
  });

  test('returns configuration incomplete when enable is requested without a complete row', async () => {
    await expect(
      t.mutation(api.system.payments.stripe.toggleEnabled, {
        sessionId,
        enabled: true,
        expectedRevision: null,
      })
    ).rejects.toMatchObject({ data: { details: { reason: 'configuration_incomplete' } } });
  });

  test('tests account before three exact read-only price requests', async () => {
    const routes: Record<string, () => Response> = {
      [`${BASE}/account`]: () => Response.json(makeStripeAccount()),
      ...Object.fromEntries(
        planKeys.map((key) => [
          `${BASE}/prices/${STRIPE_FIXTURE_PRICE_IDS[key]}`,
          () => Response.json(makeStripePrice(key)),
        ])
      ),
    };
    const stub = stubStripeFetch(routes);
    try {
      const result = await t.action(api.system.payments.stripe.testConfig, {
        sessionId,
        ...makeStripeConfigForm(),
      });
      expect(result.success).toBe(true);
      expect(stub.calls.map((call) => call.url)).toHaveLength(4);
      expect(stub.calls[0]?.url).toBe(`${BASE}/account`);
      expect(stub.calls.every((call) => call.method === 'GET')).toBe(true);
    } finally {
      stub.restore();
    }
  });

  test('stops before prices when the configured account does not match', async () => {
    const stub = stubStripeFetch({
      [`${BASE}/account`]: () => Response.json(makeStripeAccount('acct_Different001')),
    });
    try {
      const result = await t.action(api.system.payments.stripe.testConfig, {
        sessionId,
        ...makeStripeConfigForm(),
      });
      expect(result.details.issues[0]).toMatch(/^accountId:/);
      expect(stub.calls).toHaveLength(1);
    } finally {
      stub.restore();
    }
  });

  test('maps account authorization and rate limit failures to static field issues', async () => {
    for (const [status, field] of [
      [401, 'secretKey'],
      [403, 'secretKey'],
      [404, 'accountId'],
      [429, 'secretKey'],
    ] as const) {
      const stub = stubStripeFetch({ [`${BASE}/account`]: () => new Response(null, { status }) });
      try {
        const result = await t.action(api.system.payments.stripe.testConfig, {
          sessionId,
          ...makeStripeConfigForm(),
        });
        expect(result.details.issues[0]).toContain(`${field}: Stripe`);
        expect(result.details.issues[0]).not.toContain('fixture_key');
      } finally {
        stub.restore();
      }
    }
  });
});
