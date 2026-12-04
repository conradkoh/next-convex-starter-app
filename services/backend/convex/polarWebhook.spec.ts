import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../config/featureFlags';
import {
  FIXTURE_ALTERNATE_CUSTOMER_ID,
  FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
  FIXTURE_CUSTOMER_ID,
  FIXTURE_ORGANIZATION_ID,
  FIXTURE_PRODUCT_IDS,
  FIXTURE_PRODUCTION_ORGANIZATION_ID,
  FIXTURE_RECEIPT_CLOCK_MS,
  FIXTURE_SUBSCRIPTION_ID,
  FIXTURE_UNMAPPED_PRODUCT_ID,
  makeSubscriptionEnvelope,
  seedEnabledConfig,
  seedFullSession,
  signPolarRequest,
} from '../polarTestFixtures.test-support';
import { modules } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';

/**
 * Signed webhook deliveries through the registered route, then public reads and table checks.
 *
 * Every delivery is signed here, independently of production code. Expected values are
 * literals: epoch microseconds and milliseconds are computed outside the production parser.
 */

const WEBHOOK_PATH = '/webhooks/polar';
const RECEIPT_SECONDS = String(FIXTURE_RECEIPT_CLOCK_MS / 1000);
const MAX_BODY_BYTES = 262_144;

/** Epoch literals for the fixture dates. Microseconds are written in full. */
const US = {
  envelope: 1796385480123456, // 2026-12-04T11:58:00.123456Z
  modified: 1796385480000002, // 2026-12-04T11:58:00.000002Z
  later: 1796385490000000, // 2026-12-04T11:58:10.000000Z
} as const;
const MS = {
  createdAt: 1796119200000, // 2026-12-01T10:00:00.000Z
  periodEnd: 1798797600500, // 2027-01-01T10:00:00.500Z
  endedAt: 1796385540000, // 2026-12-04T11:59:00.000Z
} as const;

let t: TestConvex<typeof schema>;
let committedDisablePayments: boolean;
let configId: Id<'payment_providerConfigs'>;
let ownerId: Id<'users'>;
let ownerSession: SessionId;
let otherId: Id<'users'>;
let otherSession: SessionId;

beforeEach(async () => {
  t = convexTest(schema, modules);
  committedDisablePayments = featureFlags.disablePayments;
  featureFlags.disablePayments = false;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXTURE_RECEIPT_CLOCK_MS);
  const admin = await seedFullSession(t, 'system_admin');
  configId = await seedEnabledConfig(t, admin.userId);
  const owner = await seedFullSession(t, 'user');
  ownerId = owner.userId;
  ownerSession = owner.sessionId;
  const other = await seedFullSession(t, 'user');
  otherId = other.userId;
  otherSession = other.sessionId;
});

afterEach(() => {
  featureFlags.disablePayments = committedDisablePayments;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Posts one raw body with a valid signature unless the caller overrides headers. */
async function deliver(
  body: string | Uint8Array<ArrayBuffer>,
  webhookId: string,
  options: {
    timestamp?: string;
    key?: Uint8Array<ArrayBuffer>;
    headers?: Record<string, string>;
  } = {}
): Promise<Response> {
  const init = await signPolarRequest(
    body,
    webhookId,
    options.timestamp ?? RECEIPT_SECONDS,
    options.key
  );
  const headers = { ...(init.headers as Record<string, string>), ...(options.headers ?? {}) };
  return t.fetch(WEBHOOK_PATH, { ...init, headers });
}

/** Posts one envelope built from the options. The envelope is serialized as JSON. */
function post(
  options: Parameters<typeof makeSubscriptionEnvelope>[0],
  webhookId: string,
  deliveryOptions: Parameters<typeof deliver>[2] = {}
): Promise<Response> {
  return deliver(JSON.stringify(makeSubscriptionEnvelope(options)), webhookId, deliveryOptions);
}

/** Envelope options for the owner with the default subscription and product. */
function ownerEvent(
  type: string,
  overrides: Partial<Parameters<typeof makeSubscriptionEnvelope>[0]> = {}
): Parameters<typeof makeSubscriptionEnvelope>[0] {
  return {
    type,
    externalUserId: ownerId,
    metadata: { userId: ownerId },
    ...overrides,
  };
}

async function subscriptions(): Promise<Doc<'payment_subscriptions'>[]> {
  return t.run(async (ctx) => ctx.db.query('payment_subscriptions').collect());
}

async function receipts(): Promise<Doc<'payment_webhookEvents'>[]> {
  return t.run(async (ctx) => ctx.db.query('payment_webhookEvents').collect());
}

async function currentDto(sessionId: SessionId) {
  return t.query(api.payments.getCurrentSubscription, { sessionId });
}

async function setConfigProducts(
  productIds: Record<'basic' | 'pro' | 'business', string>
): Promise<void> {
  await t.run(async (ctx) => {
    const row = await ctx.db.get('payment_providerConfigs', configId);
    if (!row) throw new Error('payment configuration row is missing');
    await ctx.db.patch('payment_providerConfigs', configId, {
      productIds,
      revision: row.revision + 1,
    });
  });
}

// ─── Gate and transport ──────────────────────────────────────────────────────

describe('gate', () => {
  test('deployment kill switch returns 404 even with a complete stored configuration', async () => {
    featureFlags.disablePayments = true;

    const response = await post(ownerEvent('subscription.created'), 'msg_gate_01');

    expect(response.status).toBe(404);
    expect(await subscriptions()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });

  test('absent configuration returns 404', async () => {
    await t.run(async (ctx) => ctx.db.delete('payment_providerConfigs', configId));

    const response = await post(ownerEvent('subscription.created'), 'msg_gate_02');

    expect(response.status).toBe(404);
  });

  test('disabled configuration returns 404', async () => {
    await t.run(async (ctx) =>
      ctx.db.patch('payment_providerConfigs', configId, { enabled: false })
    );

    const response = await post(ownerEvent('subscription.created'), 'msg_gate_03');

    expect(response.status).toBe(404);
    expect(await receipts()).toEqual([]);
  });

  test('verification snapshot is null when the gate is off', async () => {
    featureFlags.disablePayments = true;
    expect(await t.query(internal.polarWebhook.getVerificationConfig, {})).toBeNull();
  });
});

describe('signing headers and transport', () => {
  test('missing signature header returns 401 with no writes', async () => {
    const init = await signPolarRequest(
      JSON.stringify(makeSubscriptionEnvelope(ownerEvent('subscription.created'))),
      'msg_sig_01',
      RECEIPT_SECONDS
    );
    const headers = { ...(init.headers as Record<string, string>) };
    delete headers['webhook-signature'];

    const response = await t.fetch(WEBHOOK_PATH, { ...init, headers });

    expect(response.status).toBe(401);
    expect(await subscriptions()).toEqual([]);
  });

  test('tampered body returns 401', async () => {
    const init = await signPolarRequest(
      JSON.stringify(makeSubscriptionEnvelope(ownerEvent('subscription.created'))),
      'msg_sig_02',
      RECEIPT_SECONDS
    );
    const tampered = JSON.stringify(makeSubscriptionEnvelope(ownerEvent('subscription.canceled')));

    const response = await t.fetch(WEBHOOK_PATH, { ...init, body: tampered });

    expect(response.status).toBe(401);
    expect(await receipts()).toEqual([]);
  });

  test('wrong signing key returns 401', async () => {
    const wrongKey = new Uint8Array(33).fill(1);
    const response = await post(ownerEvent('subscription.created'), 'msg_sig_03', {
      key: wrongKey,
    });
    expect(response.status).toBe(401);
  });

  test('a v2 candidate alone returns 401', async () => {
    const response = await post(ownerEvent('subscription.created'), 'msg_sig_04', {
      headers: { 'webhook-signature': 'v2,AAAA' },
    });
    expect(response.status).toBe(401);
  });

  test('one valid candidate among several is accepted', async () => {
    const init = await signPolarRequest(
      JSON.stringify(makeSubscriptionEnvelope(ownerEvent('subscription.created'))),
      'msg_sig_05',
      RECEIPT_SECONDS
    );
    const signature = (init.headers as Record<string, string>)['webhook-signature'] ?? '';
    const bogus = `v1,${'A'.repeat(43)}=`;

    const response = await deliver(
      JSON.stringify(makeSubscriptionEnvelope(ownerEvent('subscription.created'))),
      'msg_sig_05',
      {
        headers: { 'webhook-signature': `${bogus} ${signature}` },
      }
    );

    expect(response.status).toBe(204);
  });

  test('a signature header over 4096 bytes returns 401', async () => {
    const response = await post(ownerEvent('subscription.created'), 'msg_sig_06', {
      headers: { 'webhook-signature': `v1,${'A'.repeat(4097)}` },
    });
    expect(response.status).toBe(401);
  });

  test.each([
    ['stale by 301 seconds', String(Number(RECEIPT_SECONDS) - 301)],
    ['future by 301 seconds', String(Number(RECEIPT_SECONDS) + 301)],
    ['fractional seconds', `${RECEIPT_SECONDS}.5`],
    ['signed plus sign', `+${RECEIPT_SECONDS}`],
  ])('timestamp %s returns 401', async (_name, timestamp) => {
    const response = await post(ownerEvent('subscription.created'), 'msg_time_01', { timestamp });
    expect(response.status).toBe(401);
    expect(await receipts()).toEqual([]);
  });

  test('a timestamp exactly 300 seconds old is accepted', async () => {
    const response = await post(ownerEvent('subscription.created'), 'msg_time_02', {
      timestamp: String(Number(RECEIPT_SECONDS) - 300),
    });
    expect(response.status).toBe(204);
  });

  test.each(['', ' spaced', 'x'.repeat(201)])('invalid webhook-id %j returns 401', async (id) => {
    const response = await post(ownerEvent('subscription.created'), id, {});
    expect(response.status).toBe(401);
  });

  test('a body over 262144 bytes returns 413 before any write', async () => {
    const oversized = new Uint8Array(MAX_BODY_BYTES + 1).fill(0x20);

    const response = await deliver(oversized, 'msg_size_01');

    expect(response.status).toBe(413);
    expect(await receipts()).toEqual([]);
  });

  test('a signed body of exactly 262144 bytes is read', async () => {
    const json = JSON.stringify(makeSubscriptionEnvelope(ownerEvent('subscription.created')));
    const padded = json + ' '.repeat(MAX_BODY_BYTES - json.length);

    const response = await deliver(padded, 'msg_size_02');

    expect(response.status).toBe(204);
  });
});

describe('signed payload checks', () => {
  test('malformed signed JSON returns 400', async () => {
    expect((await deliver('{"type":', 'msg_json_01')).status).toBe(400);
  });

  test('invalid UTF-8 in a signed body returns 400', async () => {
    const bytes = new Uint8Array([
      0x7b, 0x22, 0x74, 0x79, 0x70, 0x65, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d,
    ]);
    expect((await deliver(bytes, 'msg_json_02')).status).toBe(400);
  });

  test('a JSON array or a missing type returns 400', async () => {
    expect((await deliver('[1,2,3]', 'msg_json_03')).status).toBe(400);
    expect((await deliver('{"data":{}}', 'msg_json_04')).status).toBe(400);
  });

  test('signed api_version mismatch returns 400', async () => {
    const response = await post(
      ownerEvent('subscription.created', { apiVersion: '2025-01' }),
      'msg_ver_01'
    );
    expect(response.status).toBe(400);
  });

  test('webhook-api-version header that disagrees returns 400', async () => {
    const response = await post(ownerEvent('subscription.created'), 'msg_ver_02', {
      headers: { 'webhook-api-version': '2025-01' },
    });
    expect(response.status).toBe(400);
  });

  test('unknown event type returns 202 without parsing its data or writing a receipt', async () => {
    const response = await deliver(
      JSON.stringify({
        type: 'customer.created',
        timestamp: 'not-a-date',
        api_version: 'x',
        data: 'garbage',
      }),
      'msg_unknown_01'
    );

    expect(response.status).toBe(202);
    expect(await receipts()).toEqual([]);
  });

  test.each([
    ['missing status', { dataOverrides: { status: undefined } }],
    ['malformed subscription UUID', { subscriptionId: 'not-a-uuid' }],
    ['version 1 customer UUID', { customerId: '5f1c2b3a-4d5e-1f60-8a71-92b3c4d5e6f7' }],
    ['unknown raw status', { status: 'bogus' }],
    ['non-boolean cancel flag', { dataOverrides: { cancel_at_period_end: 'yes' } }],
    ['impossible calendar date', { createdAt: '2026-02-30T00:00:00Z' }],
    ['missing offset', { createdAt: '2026-12-01T10:00:00' }],
    ['malformed envelope timestamp', { timestamp: '2026-12-04 11:58:00' }],
  ])('malformed snapshot (%s) returns 400 with no writes', async (_name, overrides) => {
    const response = await post(
      ownerEvent('subscription.created', overrides as never),
      'msg_bad_01'
    );

    expect(response.status).toBe(400);
    expect(await subscriptions()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });
});

// ─── Identity, scope, and conflicts ──────────────────────────────────────────

describe('references and scope', () => {
  test('non-record metadata resolves the owner from a same-scope customer row', async () => {
    const first = await post(ownerEvent('subscription.created'), 'msg_meta_01');
    expect(first.status).toBe(204);

    const envelope = makeSubscriptionEnvelope({
      type: 'subscription.updated',
      externalUserId: null,
      dataOverrides: { metadata: null },
    });
    const data = envelope.data as Record<string, unknown>;
    data.modified_at = '2026-12-04T11:58:10.000000Z';

    const response = await deliver(JSON.stringify(envelope), 'msg_meta_02');

    expect(response.status).toBe(204);
    expect(await subscriptions()).toMatchObject([{ userId: ownerId }]);
    expect(await receipts()).toHaveLength(2);
  });

  test('non-record metadata without an existing owner returns 202 without rows', async () => {
    const response = await post(
      {
        type: 'subscription.created',
        externalUserId: null,
        dataOverrides: { metadata: null },
      },
      'msg_meta_03'
    );

    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });

  test.each([
    ['unmapped_product', { productId: FIXTURE_UNMAPPED_PRODUCT_ID }],
    ['organization_mismatch', { organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID }],
  ] as const)('mutation unmatched outcome logs only %s', async (reason, overrides) => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await post(
      ownerEvent('subscription.created', {
        ...overrides,
        externalUserId: 'sentinel-user-id',
        metadata: { userId: 'sentinel-metadata-user-id' },
      }),
      `msg_log_${reason}`
    );

    expect(response.status).toBe(202);
    expect(warning).toHaveBeenCalled();
    const messages = warning.mock.calls.map(([message]) => String(message));
    expect(messages.join('\n')).toContain(reason);
    expect(messages.join('\n')).not.toContain('sentinel-user-id');
    expect(messages.join('\n')).not.toContain('sentinel-metadata-user-id');
    expect(messages.join('\n')).not.toContain('fixture-owner@example.test');
  });

  test('embedded product ID that disagrees returns 202 with no receipt', async () => {
    const response = await post(
      ownerEvent('subscription.created', {
        dataOverrides: {
          product: {
            id: FIXTURE_PRODUCT_IDS.pro,
            organization_id: FIXTURE_ORGANIZATION_ID,
            created_at: '2026-01-01T00:00:00Z',
            modified_at: null,
            is_recurring: true,
            is_archived: false,
            recurring_interval: 'month',
            recurring_interval_count: 1,
          },
        },
      }),
      'msg_ref_01'
    );
    expect(response.status).toBe(202);
    expect(await receipts()).toEqual([]);
  });

  test('two embedded organizations that disagree return 202', async () => {
    const envelope = makeSubscriptionEnvelope(ownerEvent('subscription.created'));
    const data = envelope.data as { product: { organization_id: string } };
    data.product.organization_id = FIXTURE_PRODUCTION_ORGANIZATION_ID;

    const response = await deliver(JSON.stringify(envelope), 'msg_ref_02');

    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
  });

  test('an organization outside the configured scope returns 202 and no write', async () => {
    const response = await post(
      ownerEvent('subscription.created', { organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID }),
      'msg_ref_03'
    );
    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
  });

  test('an unmapped product returns 202 and leaves no receipt', async () => {
    const response = await post(
      ownerEvent('subscription.created', { productId: FIXTURE_UNMAPPED_PRODUCT_ID }),
      'msg_ref_04'
    );

    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });

  test('an unmatched event applies after the product mapping is corrected', async () => {
    await post(
      ownerEvent('subscription.created', { productId: FIXTURE_UNMAPPED_PRODUCT_ID }),
      'msg_ref_05'
    );

    await setConfigProducts({
      basic: FIXTURE_PRODUCT_IDS.basic,
      pro: FIXTURE_PRODUCT_IDS.pro,
      business: FIXTURE_UNMAPPED_PRODUCT_ID,
    });
    const response = await post(
      ownerEvent('subscription.created', { productId: FIXTURE_UNMAPPED_PRODUCT_ID }),
      'msg_ref_05'
    );

    expect(response.status).toBe(204);
    expect((await subscriptions())[0]?.planKey).toBe('business');
    expect(await receipts()).toHaveLength(1);
  });

  test('no user reference and no known row returns 202', async () => {
    const response = await post({ type: 'subscription.created' }, 'msg_user_01');
    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
  });

  test('metadata user ID alone identifies the owner', async () => {
    const response = await post(
      { type: 'subscription.created', metadata: { userId: ownerId } },
      'msg_user_02'
    );
    expect(response.status).toBe(204);
    expect((await subscriptions())[0]?.userId).toBe(ownerId);
  });

  test.each([
    [
      'conflicting external and metadata IDs',
      { externalUserId: ownerId, metadata: { userId: otherId } },
    ],
    ['external ID that is not a user ID', { externalUserId: 'not-a-user-id', metadata: {} }],
    ['empty external ID', { externalUserId: '', metadata: {} }],
    ['oversized external ID', { externalUserId: 'x'.repeat(201), metadata: {} }],
    ['null metadata user ID', { externalUserId: null, metadata: { userId: null } }],
    ['numeric metadata user ID', { externalUserId: null, metadata: { userId: 5 } }],
    ['empty metadata user ID', { externalUserId: null, metadata: { userId: '' } }],
  ])('%s returns 202 with no write', async (_name, refs) => {
    const response = await post({ type: 'subscription.created', ...refs }, 'msg_user_03');
    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
  });

  test('an anonymous user cannot own a subscription', async () => {
    const anonymousId = await t.run(async (ctx) =>
      ctx.db.insert('users', { type: 'anonymous', name: 'Anon' })
    );
    const response = await post(
      { type: 'subscription.created', externalUserId: anonymousId, metadata: {} },
      'msg_user_04'
    );
    expect(response.status).toBe(202);
    expect(await subscriptions()).toEqual([]);
  });

  test('a delivery for another user does not move an existing owner', async () => {
    await post(ownerEvent('subscription.created'), 'msg_owner_01');
    const response = await post(
      {
        type: 'subscription.updated',
        externalUserId: otherId,
        metadata: {},
        modifiedAt: '2026-12-04T11:58:10.000000Z',
        cancelAtPeriodEnd: true,
      },
      'msg_owner_02'
    );

    expect(response.status).toBe(202);
    expect((await subscriptions())[0]?.userId).toBe(ownerId);
    expect((await currentDto(ownerSession))?.cancelAtPeriodEnd).toBe(false);
  });

  test('a changed customer ID on a known subscription returns 202', async () => {
    await post(ownerEvent('subscription.created'), 'msg_cust_01');
    const response = await post(
      ownerEvent('subscription.updated', {
        customerId: FIXTURE_ALTERNATE_CUSTOMER_ID,
        modifiedAt: '2026-12-04T11:58:10.000000Z',
      }),
      'msg_cust_02'
    );

    expect(response.status).toBe(202);
    expect((await subscriptions())[0]?.customerId).toBe(FIXTURE_CUSTOMER_ID);
  });

  test('a customer already owned by another user returns 202', async () => {
    await post(
      {
        type: 'subscription.created',
        externalUserId: otherId,
        metadata: {},
        subscriptionId: FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
      },
      'msg_cust_03'
    );
    const response = await post(ownerEvent('subscription.created'), 'msg_cust_04');

    expect(response.status).toBe(202);
    expect((await subscriptions()).map((row) => row.userId)).toEqual([otherId]);
  });

  test('a known subscription with two absent references uses only its owner', async () => {
    await post(ownerEvent('subscription.created'), 'msg_absent_01');
    const response = await post(
      {
        type: 'subscription.updated',
        modifiedAt: '2026-12-04T11:58:10.000000Z',
        cancelAtPeriodEnd: true,
      },
      'msg_absent_02'
    );

    expect(response.status).toBe(204);
    expect((await currentDto(ownerSession))?.cancelAtPeriodEnd).toBe(true);
  });

  test('scope isolation: a receipt in another scope does not block this delivery', async () => {
    await t.run(async (ctx) =>
      ctx.db.insert('payment_webhookEvents', {
        provider: 'polar',
        environment: 'production',
        organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID,
        webhookId: 'msg_shared_01',
        outcome: 'accepted',
      })
    );

    const response = await post(ownerEvent('subscription.created'), 'msg_shared_01');

    expect(response.status).toBe(204);
    expect(await receipts()).toHaveLength(2);
    expect(await subscriptions()).toHaveLength(1);
  });

  test('scope isolation: a production subscription with the same ID is not updated', async () => {
    await t.run(async (ctx) =>
      ctx.db.insert('payment_subscriptions', {
        provider: 'polar',
        environment: 'production',
        organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID,
        userId: otherId,
        subscriptionId: FIXTURE_SUBSCRIPTION_ID,
        productId: FIXTURE_PRODUCT_IDS.basic,
        planKey: 'basic',
        customerId: FIXTURE_ALTERNATE_CUSTOMER_ID,
        providerStatus: 'active',
        status: 'active',
        currentPeriodEnd: MS.periodEnd,
        endedAt: null,
        cancelAtPeriodEnd: false,
        revoked: false,
        priority: 3,
        createdAt: MS.createdAt,
        updatedAt: MS.createdAt,
      })
    );

    const response = await post(ownerEvent('subscription.created'), 'msg_shared_02');

    expect(response.status).toBe(204);
    const production = (await subscriptions()).find((row) => row.environment === 'production');
    expect(production?.userId).toBe(otherId);
    expect(production?.cancelAtPeriodEnd).toBe(false);
  });
});

// ─── Event types and status mapping ──────────────────────────────────────────

const ALL_EVENT_TYPES = [
  'subscription.created',
  'subscription.active',
  'subscription.updated',
  'subscription.canceled',
  'subscription.uncanceled',
  'subscription.cycled',
  'subscription.revoked',
  'subscription.past_due',
  'subscription.paused',
  'subscription.resumed',
  'subscription.migrated',
] as const;

describe('supported event types', () => {
  test.each(ALL_EVENT_TYPES)('%s applies one row and one receipt', async (type) => {
    const overrides = type === 'subscription.revoked' ? { endedAt: '2026-12-04T11:59:00Z' } : {};
    const response = await post(ownerEvent(type, overrides), 'msg_type_01');

    expect(response.status).toBe(204);
    expect(await subscriptions()).toHaveLength(1);
    expect(await receipts()).toHaveLength(1);
  });
});

/** Raw status to normalized status and priority, for the mapping table. */
const STATUS_TABLE = [
  { raw: 'active', endedAt: null, status: 'active', priority: 3, revoked: false },
  { raw: 'trialing', endedAt: null, status: 'trialing', priority: 3, revoked: false },
  { raw: 'past_due', endedAt: null, status: 'past_due', priority: 2, revoked: false },
  { raw: 'unpaid', endedAt: null, status: 'past_due', priority: 2, revoked: false },
  { raw: 'paused', endedAt: null, status: 'incomplete', priority: 2, revoked: false },
  { raw: 'incomplete', endedAt: null, status: 'incomplete', priority: 1, revoked: false },
  { raw: 'canceled', endedAt: null, status: 'canceled', priority: 0, revoked: false },
  {
    raw: 'canceled',
    endedAt: '2026-12-04T11:59:00Z',
    status: 'expired',
    priority: 0,
    revoked: true,
  },
  { raw: 'incomplete_expired', endedAt: null, status: 'expired', priority: 0, revoked: false },
  { raw: 'trial_ended', endedAt: null, status: 'expired', priority: 0, revoked: false },
] as const;

describe('raw status mapping', () => {
  test.each(STATUS_TABLE)(
    '$raw with ended_at $endedAt maps to $status at priority $priority',
    async ({ raw, endedAt, status, priority, revoked }) => {
      const response = await post(
        ownerEvent('subscription.updated', { status: raw, endedAt }),
        'msg_map_01'
      );
      expect(response.status).toBe(204);

      const [row] = await subscriptions();
      expect(row).toMatchObject({ providerStatus: raw, status, priority, revoked });
      expect(await currentDto(ownerSession)).toMatchObject({
        status,
        providerStatus: raw,
        canStartCheckout: priority === 0,
      });
    }
  );
});

describe('lifecycle transitions', () => {
  test('current scheduled cancellation stays live until revocation', async () => {
    await post(ownerEvent('subscription.created'), 'msg_life_01');
    await post(
      ownerEvent('subscription.canceled', {
        cancelAtPeriodEnd: true,
        modifiedAt: '2026-12-04T11:58:10.000000Z',
      }),
      'msg_life_02'
    );

    expect(await currentDto(ownerSession)).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: true,
      canStartCheckout: false,
    });
  });

  test('uncancellation clears the scheduled cancellation', async () => {
    await post(ownerEvent('subscription.created', { cancelAtPeriodEnd: true }), 'msg_life_03');
    await post(
      ownerEvent('subscription.uncanceled', { modifiedAt: '2026-12-04T11:58:10.000000Z' }),
      'msg_life_04'
    );

    expect(await currentDto(ownerSession)).toMatchObject({ cancelAtPeriodEnd: false });
  });

  test('a cycle updates the period end', async () => {
    await post(ownerEvent('subscription.created'), 'msg_life_05');
    await post(
      ownerEvent('subscription.cycled', {
        currentPeriodEnd: '2027-02-01T10:00:00Z',
        modifiedAt: '2026-12-04T11:58:10.000000Z',
      }),
      'msg_life_06'
    );

    expect(await currentDto(ownerSession)).toMatchObject({ currentPeriodEnd: 1801476000000 });
  });

  test('migration to a mapped product changes the plan key', async () => {
    await post(ownerEvent('subscription.created'), 'msg_life_07');
    await post(
      ownerEvent('subscription.migrated', {
        productId: FIXTURE_PRODUCT_IDS.pro,
        modifiedAt: '2026-12-04T11:58:10.000000Z',
      }),
      'msg_life_08'
    );

    expect(await currentDto(ownerSession)).toMatchObject({ planKey: 'pro' });
  });

  test('revocation is terminal and a later nonterminal delivery cannot reopen it', async () => {
    await post(ownerEvent('subscription.created'), 'msg_term_01');
    await post(
      ownerEvent('subscription.revoked', {
        status: 'active',
        endedAt: '2026-12-04T11:59:00Z',
        modifiedAt: '2026-12-04T11:58:10.000000Z',
      }),
      'msg_term_02'
    );
    const later = await post(
      ownerEvent('subscription.updated', { modifiedAt: '2026-12-04T11:58:20.000000Z' }),
      'msg_term_03'
    );

    expect(later.status).toBe(204);
    expect(await currentDto(ownerSession)).toMatchObject({
      status: 'expired',
      canStartCheckout: true,
    });
    expect((await subscriptions())[0]?.revoked).toBe(true);
    expect((await receipts()).find((row) => row.webhookId === 'msg_term_03')?.outcome).toBe(
      'stale'
    );
  });
});

describe('ordering and cursors', () => {
  test('an older delivery is stale and leaves the row unchanged', async () => {
    await post(
      ownerEvent('subscription.updated', {
        modifiedAt: '2026-12-04T11:58:10.000000Z',
        cancelAtPeriodEnd: true,
      }),
      'msg_ord_01'
    );
    const older = await post(
      ownerEvent('subscription.updated', { modifiedAt: '2026-12-04T11:58:00.000001Z' }),
      'msg_ord_02'
    );

    expect(older.status).toBe(204);
    expect(await currentDto(ownerSession)).toMatchObject({ cancelAtPeriodEnd: true });
    expect((await receipts()).find((row) => row.webhookId === 'msg_ord_02')?.outcome).toBe('stale');
  });

  test('microsecond revision ordering uses the full fraction', async () => {
    await post(
      ownerEvent('subscription.updated', {
        modifiedAt: '2026-12-04T11:58:00.000002Z',
        cancelAtPeriodEnd: false,
      }),
      'msg_frac_01'
    );
    const lower = await post(
      ownerEvent('subscription.updated', {
        modifiedAt: '2026-12-04T11:58:00.000001Z',
        cancelAtPeriodEnd: true,
      }),
      'msg_frac_02'
    );

    expect(lower.status).toBe(204);
    expect((await receipts()).find((row) => row.webhookId === 'msg_frac_02')?.outcome).toBe(
      'stale'
    );
    expect(await currentDto(ownerSession)).toMatchObject({ cancelAtPeriodEnd: false });
  });

  test('offset date-times compare by instant', async () => {
    await post(
      ownerEvent('subscription.updated', { modifiedAt: '2026-12-04T11:58:00.000002Z' }),
      'msg_off_01'
    );
    // 12:58:00.000003+01:00 is 11:58:00.000003Z, which is later than the first delivery.
    const later = await post(
      ownerEvent('subscription.updated', {
        modifiedAt: '2026-12-04T12:58:00.000003+01:00',
        cancelAtPeriodEnd: true,
      }),
      'msg_off_02'
    );

    expect(later.status).toBe(204);
    expect(await currentDto(ownerSession)).toMatchObject({ cancelAtPeriodEnd: true });
  });

  test('a fresh identical snapshot advances the cursor without changing updatedAt', async () => {
    await post(ownerEvent('subscription.created'), 'msg_same_01');
    const [before] = await subscriptions();
    vi.setSystemTime(FIXTURE_RECEIPT_CLOCK_MS + 5_000);

    const response = await post(ownerEvent('subscription.created'), 'msg_same_02');

    expect(response.status).toBe(204);
    const [after] = await subscriptions();
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect((await receipts()).find((row) => row.webhookId === 'msg_same_02')?.outcome).toBe(
      'accepted'
    );
  });

  test('ID tie-break: an identical snapshot with a smaller webhook ID is stale', async () => {
    await post(ownerEvent('subscription.created'), 'msg_tie_b');
    await post(ownerEvent('subscription.created'), 'msg_tie_a');

    expect((await receipts()).find((row) => row.webhookId === 'msg_tie_a')?.outcome).toBe('stale');
  });

  test('terminal rank: at the same revision, a revocation outranks a nonterminal snapshot', async () => {
    await post(
      ownerEvent('subscription.created', { modifiedAt: '2026-12-04T11:58:10.000000Z' }),
      'msg_rank_01'
    );
    const revoked = await post(
      ownerEvent('subscription.revoked', {
        modifiedAt: '2026-12-04T11:58:10.000000Z',
        endedAt: '2026-12-04T11:59:00Z',
      }),
      'msg_rank_00'
    );

    expect(revoked.status).toBe(204);
    expect((await receipts()).find((row) => row.webhookId === 'msg_rank_00')?.outcome).toBe(
      'accepted'
    );
    expect((await subscriptions())[0]?.revoked).toBe(true);
  });

  test('concurrent first deliveries with different IDs converge on one row', async () => {
    const [first, second] = await Promise.all([
      post(ownerEvent('subscription.created'), 'msg_par_01'),
      post(ownerEvent('subscription.created'), 'msg_par_02'),
    ]);

    expect([first.status, second.status]).toEqual([204, 204]);
    expect(await subscriptions()).toHaveLength(1);
    expect(await receipts()).toHaveLength(2);
  });

  test('a duplicate delivery ID writes nothing new', async () => {
    await post(ownerEvent('subscription.created'), 'msg_dup_01');
    const again = await post(ownerEvent('subscription.created'), 'msg_dup_01');

    expect(again.status).toBe(204);
    expect(await receipts()).toHaveLength(1);
    expect(await subscriptions()).toHaveLength(1);
  });
});

describe('owner ranking', () => {
  test('an older cancellation does not displace the selected active row', async () => {
    await post(ownerEvent('subscription.created'), 'msg_rank_a');
    await post(
      ownerEvent('subscription.canceled', {
        subscriptionId: FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
        customerId: FIXTURE_ALTERNATE_CUSTOMER_ID,
        status: 'canceled',
        createdAt: '2026-11-01T10:00:00Z',
      }),
      'msg_rank_b'
    );

    expect(await currentDto(ownerSession)).toMatchObject({
      status: 'active',
      canStartCheckout: false,
    });
  });

  test('equal priority ranks the later provider creation time first', async () => {
    await post(
      ownerEvent('subscription.created', {
        createdAt: '2026-12-01T10:00:00Z',
        productId: FIXTURE_PRODUCT_IDS.basic,
      }),
      'msg_tb_01'
    );
    await post(
      ownerEvent('subscription.created', {
        createdAt: '2026-12-02T10:00:00Z',
        productId: FIXTURE_PRODUCT_IDS.pro,
        subscriptionId: FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
        customerId: FIXTURE_ALTERNATE_CUSTOMER_ID,
      }),
      'msg_tb_02'
    );

    expect(await currentDto(ownerSession)).toMatchObject({ planKey: 'pro', status: 'active' });
  });

  test('equal priority and creation time ranks the larger subscription ID first', async () => {
    await post(
      ownerEvent('subscription.created', {
        productId: FIXTURE_PRODUCT_IDS.basic,
        subscriptionId: FIXTURE_SUBSCRIPTION_ID,
      }),
      'msg_tb_03'
    );
    await post(
      ownerEvent('subscription.created', {
        productId: FIXTURE_PRODUCT_IDS.pro,
        subscriptionId: FIXTURE_ALTERNATE_SUBSCRIPTION_ID,
        customerId: FIXTURE_ALTERNATE_CUSTOMER_ID,
      }),
      'msg_tb_04'
    );

    // FIXTURE_ALTERNATE_SUBSCRIPTION_ID sorts after FIXTURE_SUBSCRIPTION_ID.
    expect(await currentDto(ownerSession)).toMatchObject({ planKey: 'pro' });
  });

  test('a second session sees only its own row or null', async () => {
    await post(ownerEvent('subscription.created'), 'msg_iso_01');

    expect(await currentDto(otherSession)).toBeNull();
    expect(await currentDto(ownerSession)).not.toBeNull();
  });
});

// ─── Configuration race ──────────────────────────────────────────────────────

describe('configuration changes between verification and reconciliation', () => {
  function eventArgs(webhookId: string, overrides: Record<string, unknown> = {}) {
    return {
      type: 'subscription.created' as const,
      webhookId,
      providerRevisionUs: US.modified,
      eventUs: US.envelope,
      organizationId: FIXTURE_ORGANIZATION_ID,
      subscriptionId: FIXTURE_SUBSCRIPTION_ID,
      productId: FIXTURE_PRODUCT_IDS.basic,
      customerId: FIXTURE_CUSTOMER_ID,
      externalUserId: ownerId as string | null,
      metadataUserId: null,
      providerStatus: 'active' as const,
      createdAt: MS.createdAt,
      currentPeriodEnd: MS.periodEnd,
      endedAt: null,
      cancelAtPeriodEnd: false,
      ...overrides,
    };
  }

  test('a revision change after the snapshot returns config_changed with no write', async () => {
    const snapshot = await t.query(internal.polarWebhook.getVerificationConfig, {});
    if (!snapshot) throw new Error('verification snapshot is missing');
    expect(snapshot).not.toBeNull();
    await t.run(async (ctx) => {
      const row = await ctx.db.get('payment_providerConfigs', configId);
      if (!row) throw new Error('payment configuration row is missing');
      await ctx.db.patch('payment_providerConfigs', configId, { revision: row.revision + 1 });
    });

    const result = await t.mutation(internal.polarWebhook.applySubscriptionEvent, {
      configId: snapshot.configId,
      revision: snapshot.revision,
      event: eventArgs('msg_race_01'),
    });

    expect(result).toEqual({ outcome: 'config_changed' });
    expect(await subscriptions()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });

  test('a replaced configuration row returns config_changed', async () => {
    const snapshot = await t.query(internal.polarWebhook.getVerificationConfig, {});
    if (!snapshot) throw new Error('verification snapshot is missing');
    await t.run(async (ctx) => ctx.db.delete('payment_providerConfigs', configId));
    const replacementId = await seedEnabledConfig(t, ownerId);
    expect(replacementId).not.toBe(configId);

    const result = await t.mutation(internal.polarWebhook.applySubscriptionEvent, {
      configId: snapshot.configId,
      revision: snapshot.revision,
      event: eventArgs('msg_race_02'),
    });

    expect(result).toEqual({ outcome: 'config_changed' });
    expect(await receipts()).toEqual([]);
  });
});

describe('verification snapshot', () => {
  test('returns the configuration ID, revision, and webhook secret only', async () => {
    const snapshot = await t.query(internal.polarWebhook.getVerificationConfig, {});
    if (!snapshot) throw new Error('verification snapshot is missing');
    expect(snapshot).toEqual({
      configId,
      revision: 1,
      webhookSecret: `whsec_${'A'.repeat(44)}`,
    });
  });
});
