import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { featureFlags } from '../../../config/featureFlags';
import {
  FIXTURE_ACCESS_TOKEN,
  FIXTURE_ORGANIZATION_ID,
  FIXTURE_PRODUCT_IDS,
  FIXTURE_PRODUCTION_ORGANIZATION_ID,
  FIXTURE_WEBHOOK_SECRET,
  makeConfigForm,
  makeOrganizationResponse,
  makeProductResponse,
  seedFullSession,
} from '../../../polarTestFixtures.test-support';
import { modules } from '../../../test.setup';
import { api } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import schema from '../../schema';

/** Literal expected amounts. Kept apart from the production catalog on purpose. */
const EXPECTED_AMOUNTS = { basic: 1000, pro: 2500, business: 5000 } as const;

const SANDBOX_API = 'https://sandbox-api.polar.sh/v1';
const PRODUCTION_API = 'https://api.polar.sh/v1';
const WEBHOOK_URL = 'https://happy-otter-123.convex.site/webhooks/polar';

const PLAN_KEYS = ['basic', 'pro', 'business'] as const;

/** Organization connectivity issue. Malformed and unreachable organization reads use it. */
const ORGANIZATION_CONNECTIVITY_ISSUE =
  'organizationId: Polar could not be reached or returned an unexpected response.';

let t: TestConvex<typeof schema>;
let committedDisablePayments: boolean;

beforeEach(() => {
  t = convexTest(schema, modules);
  committedDisablePayments = featureFlags.disablePayments;
  vi.stubEnv('CONVEX_SITE_URL', 'https://happy-otter-123.convex.site/');
});

afterEach(() => {
  featureFlags.disablePayments = committedDisablePayments;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

async function readConfigRow(): Promise<Doc<'payment_providerConfigs'> | null> {
  return t.run(async (ctx) => ctx.db.query('payment_providerConfigs').first());
}

/** Returns the stored opaque revision, or null when no row exists. */
async function currentRevision(): Promise<string | null> {
  const row = await readConfigRow();
  return row ? `${row._id}:${row.revision}` : null;
}

async function saveConfig(
  sessionId: SessionId,
  overrides: Parameters<typeof makeConfigForm>[0] = {},
  expectedRevision: string | null = null
) {
  return t.mutation(api.system.payments.polar.updateConfig, {
    sessionId,
    expectedRevision,
    ...makeConfigForm(overrides),
  });
}

async function saveAndEnable(sessionId: SessionId): Promise<string> {
  const saved = await saveConfig(sessionId);
  const enabled = await t.mutation(api.system.payments.polar.toggleEnabled, {
    sessionId,
    enabled: true,
    expectedRevision: saved.revision,
  });
  return enabled.revision as string;
}

// ─── Polar HTTP substitute ───────────────────────────────────────────────────

type FetchRecord = {
  url: string;
  method: string;
  authorization: string | null;
  polarVersion: string | null;
  redirect: string | undefined;
};

let fetchRecords: FetchRecord[];
let unexpectedRequests: string[];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Stubs global fetch. Requests outside `routes` are recorded and rejected.
 * Callers assert `unexpectedRequests` stays empty.
 */
function stubPolarFetch(routes: Record<string, () => Response>): void {
  fetchRecords = [];
  unexpectedRequests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      fetchRecords.push({
        url,
        method: init?.method ?? 'GET',
        authorization: headers.get('Authorization'),
        polarVersion: headers.get('Polar-Version'),
        redirect: init?.redirect,
      });
      const route = routes[url];
      if (!route) {
        unexpectedRequests.push(url);
        throw new TypeError(`Unexpected request in test: ${url}`);
      }
      return route();
    })
  );
}

function orgUrl(id: string = FIXTURE_ORGANIZATION_ID, base: string = SANDBOX_API): string {
  return `${base}/organizations/${id}`;
}

function productUrl(id: string, base: string = SANDBOX_API): string {
  return `${base}/products/${id}`;
}

/** Successful routes for the default sandbox form: one organization and three products. */
function successRoutes(
  organizationId: string = FIXTURE_ORGANIZATION_ID
): Record<string, () => Response> {
  const routes: Record<string, () => Response> = {
    [orgUrl(organizationId)]: () => jsonResponse(200, makeOrganizationResponse(organizationId)),
  };
  for (const key of PLAN_KEYS) {
    const productId = FIXTURE_PRODUCT_IDS[key];
    routes[productUrl(productId)] = () =>
      jsonResponse(200, makeProductResponse(productId, organizationId, EXPECTED_AMOUNTS[key]));
  }
  return routes;
}

/** Replaces one product read with a response built from the successful fixture. */
function productRoute(
  key: keyof typeof FIXTURE_PRODUCT_IDS,
  mutate: (product: Record<string, unknown>) => Record<string, unknown>
): () => Response {
  const productId = FIXTURE_PRODUCT_IDS[key];
  return () =>
    jsonResponse(
      200,
      mutate(makeProductResponse(productId, FIXTURE_ORGANIZATION_ID, EXPECTED_AMOUNTS[key]))
    );
}

/** Asserts that a stored object contains none of the given secret literals. */
function expectNoSecrets(value: unknown, secrets: string[]): void {
  const serialized = JSON.stringify(value);
  for (const secret of secrets) {
    expect(serialized).not.toContain(secret);
  }
}

// ─── Access control ──────────────────────────────────────────────────────────

describe('payment setup access', () => {
  test('standard user is forbidden from every setup endpoint', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'user');
    stubPolarFetch({});

    await expect(t.query(api.system.payments.polar.getConfig, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'FORBIDDEN', details: { permission: 'system_admin:access' } },
      }
    );
    await expect(
      t.mutation(api.system.payments.polar.updateConfig, {
        sessionId,
        expectedRevision: null,
        ...makeConfigForm(),
      })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    await expect(
      t.mutation(api.system.payments.polar.toggleEnabled, {
        sessionId,
        enabled: true,
        expectedRevision: null,
      })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    await expect(
      t.action(api.system.payments.polar.testConfig, { sessionId, ...makeConfigForm() })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    await expect(
      t.mutation(api.system.payments.polar.resetConfig, { sessionId, expectedRevision: null })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    expect(unexpectedRequests).toEqual([]);
    expect(fetchRecords).toEqual([]);
  });

  test('business administrator is forbidden from every setup endpoint', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'user', ['admin']);

    await expect(t.query(api.system.payments.polar.getConfig, { sessionId })).rejects.toMatchObject(
      {
        data: { code: 'FORBIDDEN' },
      }
    );
    await expect(
      t.mutation(api.system.payments.polar.resetConfig, { sessionId, expectedRevision: null })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
  });

  test('system administrator reads an empty configuration with the derived webhook URL', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    const result = await t.query(api.system.payments.polar.getConfig, { sessionId });

    expect(result).toEqual({ config: null, webhookUrl: WEBHOOK_URL });
  });

  test('anonymous session is forbidden and unknown session is not authenticated', async () => {
    openDeployment();
    const anonymous = await seedAnonymousSession();
    const unknown = 'no-such-session' as SessionId;

    await expect(
      t.query(api.system.payments.polar.getConfig, { sessionId: anonymous })
    ).rejects.toMatchObject({
      data: { code: 'FORBIDDEN' },
    });
    await expect(
      t.query(api.system.payments.polar.getConfig, { sessionId: unknown })
    ).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
  });

  test('locked deployment checks authentication and permission before the kill switch', async () => {
    expect(featureFlags.disablePayments).toBe(true);
    const standard = await seedFullSession(t, 'user');
    const admin = await seedFullSession(t, 'system_admin');
    const unknown = 'no-such-session' as SessionId;
    stubPolarFetch({});

    await expect(
      t.query(api.system.payments.polar.getConfig, { sessionId: standard.sessionId })
    ).rejects.toMatchObject({
      data: { code: 'FORBIDDEN' },
    });
    await expect(
      t.query(api.system.payments.polar.getConfig, { sessionId: unknown })
    ).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
    await expect(
      t.query(api.system.payments.polar.getConfig, { sessionId: admin.sessionId })
    ).rejects.toMatchObject({
      data: { code: 'FEATURE_DISABLED', message: 'Payments are disabled.' },
    });
    await expect(
      t.mutation(api.system.payments.polar.updateConfig, {
        sessionId: admin.sessionId,
        expectedRevision: null,
        ...makeConfigForm(),
      })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    await expect(
      t.action(api.system.payments.polar.testConfig, {
        sessionId: admin.sessionId,
        ...makeConfigForm(),
      })
    ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });
    await expect(
      t.action(api.system.payments.polar.testConfig, {
        sessionId: standard.sessionId,
        ...makeConfigForm(),
      })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
    expect(fetchRecords).toEqual([]);
  });
});

// ─── Public app info ─────────────────────────────────────────────────────────

describe('app info payment availability', () => {
  test('committed default-off flag reports disabled on an empty database', async () => {
    expect(featureFlags.disablePayments).toBe(true);

    const info = await t.query(api.appinfo.get, {});

    expect(info).toEqual({
      version: '1.0.0',
      googleAuthAvailable: false,
      googleAuthDetails: {
        isConfiguredInDatabase: false,
        isEnabled: false,
        hasClientId: false,
        hasClientSecret: false,
      },
      paymentsAvailable: false,
      paymentsDetails: { status: 'disabled', killSwitchOn: true },
    });
  });

  test('opted-in deployment without a row reports unconfigured', async () => {
    openDeployment();

    const info = await t.query(api.appinfo.get, {});

    expect(info.paymentsAvailable).toBe(false);
    expect(info.paymentsDetails).toEqual({ status: 'unconfigured', killSwitchOn: false });
  });

  test('complete disabled configuration reports disabled with the kill switch off', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);

    const info = await t.query(api.appinfo.get, {});

    expect(info.paymentsAvailable).toBe(false);
    expect(info.paymentsDetails).toEqual({ status: 'disabled', killSwitchOn: false });
  });

  test('enabled configuration reports enabled', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveAndEnable(sessionId);

    const info = await t.query(api.appinfo.get, {});

    expect(info.paymentsAvailable).toBe(true);
    expect(info.paymentsDetails).toEqual({ status: 'enabled', killSwitchOn: false });
  });

  test('incomplete stored row reports unconfigured even when switched on', async () => {
    openDeployment();
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', { type: 'anonymous', name: 'Admin' });
      await ctx.db.insert('payment_providerConfigs', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: FIXTURE_ORGANIZATION_ID,
        appOrigin: 'http://app.example.test',
        accessToken: FIXTURE_ACCESS_TOKEN,
        webhookSecret: FIXTURE_WEBHOOK_SECRET,
        productIds: { ...FIXTURE_PRODUCT_IDS },
        enabled: true,
        configuredBy: userId,
        configuredAt: Date.now(),
        revision: 3,
      });
    });

    const info = await t.query(api.appinfo.get, {});

    expect(info.paymentsDetails).toEqual({ status: 'unconfigured', killSwitchOn: false });
  });

  test('reset returns availability to unconfigured', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveAndEnable(sessionId);
    const row = await readConfigRow();
    await t.mutation(api.system.payments.polar.resetConfig, {
      sessionId,
      expectedRevision: `${row?._id}:${row?.revision}`,
    });

    const info = await t.query(api.appinfo.get, {});

    expect(info.paymentsDetails).toEqual({ status: 'unconfigured', killSwitchOn: false });
  });

  test('legacy Google and version fields keep concrete values', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('appInfo', { latestVersion: '2.3.4' });
      const userId = await ctx.db.insert('users', { type: 'anonymous', name: 'Admin' });
      await ctx.db.insert('auth_providerConfigs', {
        type: 'google',
        enabled: true,
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUris: [],
        configuredBy: userId,
        configuredAt: Date.now(),
      });
    });

    const info = await t.query(api.appinfo.get, {});

    expect(info.version).toBe('2.3.4');
    expect(info.googleAuthAvailable).toBe(true);
    expect(info.googleAuthDetails).toEqual({
      isConfiguredInDatabase: true,
      isEnabled: true,
      hasClientId: true,
      hasClientSecret: true,
    });
  });
});

// ─── Configuration validation and DTO ───────────────────────────────────────

describe('configuration validation', () => {
  test('absent configuration returns null with the derived webhook URL', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    vi.stubEnv('CONVEX_SITE_URL', 'https://happy-otter-123.convex.site///');

    const result = await t.query(api.system.payments.polar.getConfig, { sessionId });

    expect(result.config).toBeNull();
    expect(result.webhookUrl).toBe(WEBHOOK_URL);
  });

  test('webhook URL is null when the platform site URL is empty', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    vi.stubEnv('CONVEX_SITE_URL', '');

    const result = await t.query(api.system.payments.polar.getConfig, { sessionId });

    expect(result.webhookUrl).toBeNull();
  });

  test('DTO exposes presence flags and never a secret value', async () => {
    openDeployment();
    const { sessionId, userId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);

    const result = await t.query(api.system.payments.polar.getConfig, { sessionId });

    expect(result.config).toMatchObject({
      provider: 'polar',
      enabled: false,
      environment: 'sandbox',
      organizationId: FIXTURE_ORGANIZATION_ID,
      appOrigin: 'https://app.example.test',
      productIds: FIXTURE_PRODUCT_IDS,
      hasAccessToken: true,
      hasWebhookSecret: true,
      configuredBy: userId,
    });
    expect(result.config).not.toHaveProperty('accessToken');
    expect(result.config).not.toHaveProperty('webhookSecret');
    expectNoSecrets(result, [FIXTURE_ACCESS_TOKEN, FIXTURE_WEBHOOK_SECRET]);
  });

  test('rejects a malformed environment', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await expect(saveConfig(sessionId, { environment: 'staging' })).rejects.toMatchObject({
      data: {
        code: 'INVALID_INPUT',
        message: 'Environment must be sandbox or production.',
        details: { field: 'environment' },
      },
    });
  });

  test('rejects malformed and non-version-4 organization IDs', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    for (const organizationId of [
      'not-a-uuid',
      '3c9d7a10-8e2f-1b61-9d0c-7a5e1f2b3c44',
      '3c9d7a10-8e2f-4b61-1d0c-7a5e1f2b3c44',
    ]) {
      await expect(saveConfig(sessionId, { organizationId })).rejects.toMatchObject({
        data: { code: 'INVALID_INPUT', details: { field: 'organizationId' } },
      });
    }
  });

  test.each([
    ['  HTTPS://App.Example.test/  ', 'https://app.example.test'],
    ['https://bücher.example/', 'https://xn--bcher-kva.example'],
    ['https://App.Example.test./', 'https://app.example.test.'],
    ['https://app.example.test:00008443/', 'https://app.example.test:8443'],
    ['https://app.example.test:00000443/', 'https://app.example.test'],
  ])('stores the canonical origin for input %j', async (appOrigin, canonical) => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await saveConfig(sessionId, { appOrigin });

    const result = await t.query(api.system.payments.polar.getConfig, { sessionId });
    expect(result.config?.appOrigin).toBe(canonical);
  });

  test('rejects origins with a path, query, fragment, credentials, or an unsafe scheme', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const badOrigins = [
      'https://app.example.test/app',
      'https://app.example.test?x=1',
      'https://app.example.test/#top',
      'https://app.example.test/?',
      'https://app.example.test//',
      'https://user@app.example.test',
      'https://app.example.test\\app',
      'ftp://app.example.test',
      'http://app.example.test',
      `https://${'a'.repeat(510)}.test`,
      'https://@app.example.test',
      'https://app.example.test/.',
      'https://app.example.test/%2e',
      'https://app.example.test#',
      'https://app.example.test:\t8080',
      'https://app.example.test:65536',
      'http://127.1',
      'http://[0:0:0:0:0:0:0:1]',
      'http://localhost.',
    ];

    for (const appOrigin of badOrigins) {
      await expect(saveConfig(sessionId, { appOrigin })).rejects.toMatchObject({
        data: { code: 'INVALID_INPUT', details: { field: 'appOrigin' } },
      });
    }
  });

  test.each(['https://app.example.test:', 'https://app.example.test:/'])(
    'rejects an empty port in origin %j without saving',
    async (appOrigin) => {
      openDeployment();
      const { sessionId } = await seedFullSession(t, 'system_admin');

      await expect(saveConfig(sessionId, { appOrigin })).rejects.toMatchObject({
        data: { code: 'INVALID_INPUT', details: { field: 'appOrigin' } },
      });
      expect(await readConfigRow()).toBeNull();
    }
  );

  test('allows HTTP only for the three sandbox local hosts', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    const allowed = [
      ['http://localhost:3000/', 'http://localhost:3000'],
      ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
      ['http://[::1]:3000/', 'http://[::1]:3000'],
    ] as const;
    for (const [appOrigin, canonical] of allowed) {
      await saveConfig(sessionId, { appOrigin }, await currentRevision());
      const result = await t.query(api.system.payments.polar.getConfig, { sessionId });
      expect(result.config?.appOrigin).toBe(canonical);
    }

    await expect(
      saveConfig(
        sessionId,
        { environment: 'production', appOrigin: 'http://localhost:3000' },
        await currentRevision()
      )
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'appOrigin' } } });
    const result = await t.query(api.system.payments.polar.getConfig, { sessionId });
    expect(result.config?.environment).toBe('sandbox');
    expect(result.config?.appOrigin).toBe('http://[::1]:3000');
  });

  test('rejects malformed access tokens', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    for (const accessToken of ['polar_oat_', 'oat_abc', 'polar_oat_has space']) {
      await expect(saveConfig(sessionId, { accessToken })).rejects.toMatchObject({
        data: { code: 'INVALID_INPUT', details: { field: 'accessToken' } },
      });
    }
  });

  test('rejects malformed webhook secrets', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    const badSecrets = [
      'secret_without_prefix_padding_1234567890',
      `whsec_${'A'.repeat(42)}`, // 31 decoded bytes
      `whsec_${'A'.repeat(40)}==`, // misplaced padding on a 40-character body
      `whsec_${'A'.repeat(41)}=`, // invalid padding length
      'whsec_!!!!',
    ];
    for (const webhookSecret of badSecrets) {
      await expect(saveConfig(sessionId, { webhookSecret })).rejects.toMatchObject({
        data: { code: 'INVALID_INPUT', details: { field: 'webhookSecret' } },
      });
    }
  });

  test('accepts URL-safe and standard base64 webhook secrets', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await saveConfig(sessionId, { webhookSecret: `whsec_${'-'.repeat(43)}` });
    await saveConfig(
      sessionId,
      { webhookSecret: `whsec_${'A'.repeat(43)}=` },
      (await currentRevision()) as string
    );

    const row = await readConfigRow();
    expect(row?.webhookSecret).toBe(`whsec_${'A'.repeat(43)}=`);
  });

  test('rejects duplicate product IDs at each later catalog field', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await expect(
      saveConfig(sessionId, {
        productIds: { ...FIXTURE_PRODUCT_IDS, pro: FIXTURE_PRODUCT_IDS.basic },
      })
    ).rejects.toMatchObject({
      data: { code: 'INVALID_INPUT', details: { field: 'productIds.pro' } },
    });
    await expect(
      saveConfig(sessionId, {
        productIds: { ...FIXTURE_PRODUCT_IDS, business: FIXTURE_PRODUCT_IDS.basic.toUpperCase() },
      })
    ).rejects.toMatchObject({
      data: { code: 'INVALID_INPUT', details: { field: 'productIds.business' } },
    });
  });

  test('normalizes product ID case before storing', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await saveConfig(sessionId, {
      productIds: { ...FIXTURE_PRODUCT_IDS, basic: FIXTURE_PRODUCT_IDS.basic.toUpperCase() },
    });

    const row = await readConfigRow();
    expect(row?.productIds.basic).toBe(FIXTURE_PRODUCT_IDS.basic);
  });

  test('partial product inputs name the missing product', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await expect(
      saveConfig(sessionId, {
        productIds: { basic: FIXTURE_PRODUCT_IDS.basic, pro: FIXTURE_PRODUCT_IDS.pro },
      })
    ).rejects.toMatchObject({
      data: { code: 'INVALID_INPUT', details: { field: 'productIds.business' } },
    });
  });

  test('reports the first failing field in validation order', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await expect(
      saveConfig(sessionId, {
        environment: 'staging',
        productIds: { basic: 'bad', pro: 'bad', business: 'bad' },
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'environment' } } });
  });

  test('blank saved secrets fall back for the same scope', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);

    await saveConfig(
      sessionId,
      { accessToken: '  ', webhookSecret: '' },
      (await currentRevision()) as string
    );

    const after = await readConfigRow();
    expect(after?.accessToken).toBe(FIXTURE_ACCESS_TOKEN);
    expect(after?.webhookSecret).toBe(FIXTURE_WEBHOOK_SECRET);
  });

  test('blank secrets are rejected after an environment change', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);

    await expect(
      saveConfig(
        sessionId,
        { environment: 'production', accessToken: '', webhookSecret: '' },
        (await currentRevision()) as string
      )
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'accessToken' } } });
  });

  test('blank secrets are rejected after an organization change', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);

    await expect(
      saveConfig(
        sessionId,
        { organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID, accessToken: '', webhookSecret: '' },
        (await currentRevision()) as string
      )
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT', details: { field: 'accessToken' } } });
  });
});

// ─── Save, enable, and reset state ──────────────────────────────────────────

describe('configuration state', () => {
  test('initial save stores a disabled configuration at revision 1', async () => {
    openDeployment();
    const { sessionId, userId } = await seedFullSession(t, 'system_admin');

    const result = await saveConfig(sessionId);

    const row = await readConfigRow();
    expect(row).toMatchObject({
      provider: 'polar',
      enabled: false,
      revision: 1,
      configuredBy: userId,
    });
    expect(result.revision).toBe(`${row?._id}:1`);
  });

  test('simultaneous initial saves leave exactly one row', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    const outcomes = await Promise.allSettled([saveConfig(sessionId), saveConfig(sessionId)]);

    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ reason: { data: { code: 'CONFLICT' } } });
    const rows = await t.run(async (ctx) => ctx.db.query('payment_providerConfigs').collect());
    expect(rows).toHaveLength(1);
  });

  test('stale save is rejected without changing the row', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);
    const before = await readConfigRow();

    await expect(
      saveConfig(sessionId, { appOrigin: 'https://other.example.test' }, null)
    ).rejects.toMatchObject({
      data: { code: 'CONFLICT' },
    });

    expect(await readConfigRow()).toEqual(before);
  });

  test('identical save returns the current revision and preserves the whole row', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const first = await saveConfig(sessionId);
    const before = await readConfigRow();

    const second = await saveConfig(sessionId, {}, first.revision);

    expect(second.revision).toBe(first.revision);
    expect(await readConfigRow()).toEqual(before);
  });

  test('changed save bumps the revision and refreshes audit fields', async () => {
    openDeployment();
    const { sessionId, userId } = await seedFullSession(t, 'system_admin');
    const first = await saveConfig(sessionId);
    const enabled = await t.mutation(api.system.payments.polar.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: first.revision,
    });
    const before = await readConfigRow();

    const changed = await saveConfig(
      sessionId,
      { appOrigin: 'https://next.example.test' },
      enabled.revision
    );

    const after = await readConfigRow();
    expect(changed.revision).toBe(`${before?._id}:3`);
    expect(after).toMatchObject({
      revision: 3,
      enabled: true,
      appOrigin: 'https://next.example.test',
      configuredBy: userId,
    });
    expect(after?.configuredAt).toBeGreaterThanOrEqual(before?.configuredAt ?? 0);
  });

  test('toggle to the stored value preserves the whole row', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const saved = await saveConfig(sessionId);
    const before = await readConfigRow();

    const result = await t.mutation(api.system.payments.polar.toggleEnabled, {
      sessionId,
      enabled: false,
      expectedRevision: saved.revision,
    });

    expect(result.revision).toBe(saved.revision);
    expect(await readConfigRow()).toEqual(before);
  });

  test('toggle changes only enabled and audit fields', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const saved = await saveConfig(sessionId);
    const before = await readConfigRow();

    await t.mutation(api.system.payments.polar.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: saved.revision,
    });

    const after = await readConfigRow();
    expect(after).toMatchObject({ enabled: true, revision: 2 });
    expect(after).toMatchObject({
      accessToken: before?.accessToken,
      webhookSecret: before?.webhookSecret,
      appOrigin: before?.appOrigin,
      productIds: before?.productIds,
      environment: before?.environment,
      organizationId: before?.organizationId,
    });
  });

  test('toggle requires a complete saved configuration', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    await expect(
      t.mutation(api.system.payments.polar.toggleEnabled, {
        sessionId,
        enabled: true,
        expectedRevision: null,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT' } });

    await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', { type: 'anonymous', name: 'Admin' });
      await ctx.db.insert('payment_providerConfigs', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: FIXTURE_ORGANIZATION_ID,
        appOrigin: 'not-an-origin',
        accessToken: FIXTURE_ACCESS_TOKEN,
        webhookSecret: FIXTURE_WEBHOOK_SECRET,
        productIds: { ...FIXTURE_PRODUCT_IDS },
        enabled: false,
        configuredBy: userId,
        configuredAt: Date.now(),
        revision: 1,
      });
    });
    const incomplete = await readConfigRow();

    await expect(
      t.mutation(api.system.payments.polar.toggleEnabled, {
        sessionId,
        enabled: true,
        expectedRevision: `${incomplete?._id}:1`,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT' } });
    expect(await readConfigRow()).toEqual(incomplete);
  });

  test('stale toggle is rejected', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const saved = await saveConfig(sessionId);
    await t.mutation(api.system.payments.polar.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: saved.revision,
    });

    await expect(
      t.mutation(api.system.payments.polar.toggleEnabled, {
        sessionId,
        enabled: false,
        expectedRevision: saved.revision,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
  });

  test('reset deletes only the configuration and keeps billing records', async () => {
    openDeployment();
    const { sessionId, userId } = await seedFullSession(t, 'system_admin');
    const saved = await saveConfig(sessionId);
    const subscriptionId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('payment_subscriptions', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: FIXTURE_ORGANIZATION_ID,
        userId,
        subscriptionId: 'sub_fixture_1',
        productId: FIXTURE_PRODUCT_IDS.pro,
        planKey: 'pro',
        customerId: 'cus_fixture_1',
        providerStatus: 'active',
        status: 'active',
        currentPeriodEnd: Date.now() + 1_000,
        endedAt: null,
        cancelAtPeriodEnd: false,
        revoked: false,
        priority: 3,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await ctx.db.insert('payment_webhookEvents', {
        provider: 'polar',
        environment: 'sandbox',
        organizationId: FIXTURE_ORGANIZATION_ID,
        webhookId: 'msg_fixture_1',
        outcome: 'accepted',
        cursor: {
          subscription: id,
          providerRevisionUs: 1_000_000,
          eventUs: 1_000_000,
          terminalRank: 0,
        },
      });
      return id;
    });

    await t.mutation(api.system.payments.polar.resetConfig, {
      sessionId,
      expectedRevision: saved.revision,
    });

    expect(await readConfigRow()).toBeNull();
    const subscriptions = await t.run(async (ctx) =>
      ctx.db.query('payment_subscriptions').collect()
    );
    const receipts = await t.run(async (ctx) => ctx.db.query('payment_webhookEvents').collect());
    expect(subscriptions.map((row) => row._id)).toEqual([subscriptionId]);
    expect(receipts).toHaveLength(1);
  });

  test('reset with the old revision after recreate is a conflict', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const first = await saveConfig(sessionId);
    await t.mutation(api.system.payments.polar.resetConfig, {
      sessionId,
      expectedRevision: first.revision,
    });
    const recreated = await saveConfig(sessionId);
    expect(recreated.revision).not.toBe(first.revision);

    await expect(
      t.mutation(api.system.payments.polar.resetConfig, {
        sessionId,
        expectedRevision: first.revision,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    expect(await readConfigRow()).not.toBeNull();
  });

  test('reset with a null revision succeeds when no row exists', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');

    const result = await t.mutation(api.system.payments.polar.resetConfig, {
      sessionId,
      expectedRevision: null,
    });

    expect(result).toMatchObject({ success: true, revision: null });
  });
});

// ─── Provider Test ───────────────────────────────────────────────────────────

describe('provider Test', () => {
  test('unauthorized Test and invalid local input never call fetch', async () => {
    openDeployment();
    const standard = await seedFullSession(t, 'user');
    const admin = await seedFullSession(t, 'system_admin');
    stubPolarFetch(successRoutes());

    await expect(
      t.action(api.system.payments.polar.testConfig, {
        sessionId: standard.sessionId,
        ...makeConfigForm(),
      })
    ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });

    const invalid = await t.action(api.system.payments.polar.testConfig, {
      sessionId: admin.sessionId,
      ...makeConfigForm({ environment: 'staging', productIds: { basic: 'bad' } }),
    });
    expect(invalid.success).toBe(false);
    expect(invalid.details.issues).toEqual([
      'environment: Environment must be sandbox or production.',
      'productIds.basic: Basic product ID must be a version 4 UUID.',
      'productIds.pro: Pro product ID must be a version 4 UUID.',
      'productIds.business: Business product ID must be a version 4 UUID.',
    ]);
    expect(fetchRecords).toEqual([]);
  });

  test('successful Test uses unsaved overrides and saved same-scope secrets', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    await saveConfig(sessionId);
    const overrideBasic = '4b7c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4';
    stubPolarFetch({
      ...successRoutes(),
      [productUrl(overrideBasic)]: () =>
        jsonResponse(
          200,
          makeProductResponse(overrideBasic, FIXTURE_ORGANIZATION_ID, EXPECTED_AMOUNTS.basic)
        ),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm({
        accessToken: '',
        webhookSecret: '',
        productIds: { ...FIXTURE_PRODUCT_IDS, basic: overrideBasic },
      }),
    });

    expect(result).toEqual({
      success: true,
      message: expect.any(String),
      details: { issues: [] },
    });
    expect(unexpectedRequests).toEqual([]);
    expect(fetchRecords.map((record) => record.url)).toEqual([
      orgUrl(),
      productUrl(overrideBasic),
      productUrl(FIXTURE_PRODUCT_IDS.pro),
      productUrl(FIXTURE_PRODUCT_IDS.business),
    ]);
    for (const record of fetchRecords) {
      expect(record).toMatchObject({
        method: 'GET',
        authorization: `Bearer ${FIXTURE_ACCESS_TOKEN}`,
        polarVersion: '2026-10',
        redirect: 'error',
      });
    }
    expectNoSecrets(result, [FIXTURE_ACCESS_TOKEN, FIXTURE_WEBHOOK_SECRET]);
  });

  test('production scope uses the production host', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const routes = successRoutes(FIXTURE_PRODUCTION_ORGANIZATION_ID);
    stubPolarFetch(
      Object.fromEntries(
        Object.entries(routes).map(([url, route]) => [
          url.replace(SANDBOX_API, PRODUCTION_API),
          route,
        ])
      )
    );

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm({
        environment: 'production',
        organizationId: FIXTURE_PRODUCTION_ORGANIZATION_ID,
      }),
    });

    expect(result.success).toBe(true);
    expect(fetchRecords[0]?.url).toBe(orgUrl(FIXTURE_PRODUCTION_ORGANIZATION_ID, PRODUCTION_API));
    expect(unexpectedRequests).toEqual([]);
  });

  test.each([
    [401, 'accessToken: Polar rejected the access token.'],
    [403, 'accessToken: The access token lacks the required scope or access.'],
    [404, 'organizationId: Polar could not find this organization in the selected environment.'],
    [429, 'accessToken: Polar rate limit reached. Try again later.'],
    [500, ORGANIZATION_CONNECTIVITY_ISSUE],
  ])('organization status %i stops before product reads', async (status, issue) => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [orgUrl()]: () => new Response('SENTINEL_PROVIDER_BODY_7f3', { status }),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result).toMatchObject({ success: false, details: { issues: [issue] } });
    expect(fetchRecords.map((record) => record.url)).toEqual([orgUrl()]);
    expectNoSecrets(result, ['SENTINEL_PROVIDER_BODY_7f3']);
  });

  test.each([
    ['missing capabilities', { id: FIXTURE_ORGANIZATION_ID }],
    ['missing API capability', { id: FIXTURE_ORGANIZATION_ID, capabilities: {} }],
    [
      'non-boolean API capability',
      { id: FIXTURE_ORGANIZATION_ID, capabilities: { api_access: 'false' } },
    ],
    ['missing ID', { capabilities: { api_access: true } }],
    ['non-string ID', { id: 17, capabilities: { api_access: true } }],
  ])(
    'malformed organization body with %s returns the organization connectivity issue',
    async (_label, body) => {
      openDeployment();
      const { sessionId } = await seedFullSession(t, 'system_admin');
      await saveConfig(sessionId);
      const before = await readConfigRow();
      stubPolarFetch({
        ...successRoutes(),
        [orgUrl()]: () => jsonResponse(200, body),
      });

      const result = await t.action(api.system.payments.polar.testConfig, {
        sessionId,
        ...makeConfigForm(),
      });

      expect(result).toMatchObject({ success: false });
      expect(result.details.issues).toEqual([ORGANIZATION_CONNECTIVITY_ISSUE]);
      expect(fetchRecords.map((record) => record.url)).toEqual([orgUrl()]);
      expect(unexpectedRequests).toEqual([]);
      expect(await readConfigRow()).toEqual(before);
    }
  );

  test('disabled API capability is reported on the organization field', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [orgUrl()]: () =>
        jsonResponse(200, { id: FIXTURE_ORGANIZATION_ID, capabilities: { api_access: false } }),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result.details.issues).toEqual([
      'organizationId: API access is disabled for this organization.',
    ]);
    expect(fetchRecords).toHaveLength(1);
  });

  test('wrong organization echo is rejected', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [orgUrl()]: () =>
        jsonResponse(200, makeOrganizationResponse(FIXTURE_PRODUCTION_ORGANIZATION_ID)),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result.details.issues).toEqual([
      'organizationId: Polar returned a different organization.',
    ]);
  });

  test.each([
    [
      'draft product',
      (p: Record<string, unknown>) => ({ ...p, visibility: 'draft' }),
      'Pro (productIds.pro): Product is a draft. Make it public or private.',
    ],
    [
      'archived product',
      (p: Record<string, unknown>) => ({ ...p, is_archived: true }),
      'Pro (productIds.pro): Product is archived.',
    ],
    [
      'non-recurring product',
      (p: Record<string, unknown>) => ({ ...p, is_recurring: false }),
      'Pro (productIds.pro): Product must be recurring.',
    ],
    [
      'yearly interval',
      (p: Record<string, unknown>) => ({ ...p, recurring_interval: 'year' }),
      'Pro (productIds.pro): Product must bill once per month.',
    ],
    [
      'two-month interval count',
      (p: Record<string, unknown>) => ({ ...p, recurring_interval_count: 2 }),
      'Pro (productIds.pro): Product must bill once per month.',
    ],
    [
      'currency drift',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [{ ...(p.prices as Record<string, unknown>[])[0], price_currency: 'eur' }],
      }),
      'Pro (productIds.pro): Active price must use USD.',
    ],
    [
      'amount drift',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [{ ...(p.prices as Record<string, unknown>[])[0], price_amount: 2400 }],
      }),
      'Pro (productIds.pro): Active price amount does not match the plan.',
    ],
    [
      'extra live price',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [
          ...(p.prices as unknown[]),
          { ...(p.prices as Record<string, unknown>[])[0], id: 'extra', is_archived: false },
        ],
      }),
      'Pro (productIds.pro): Product must have exactly one active price.',
    ],
    [
      'ad hoc active price',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [{ ...(p.prices as Record<string, unknown>[])[0], source: 'ad_hoc' }],
      }),
      'Pro (productIds.pro): Active price must be a fixed catalog price.',
    ],
    [
      'metered active price',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [{ ...(p.prices as Record<string, unknown>[])[0], amount_type: 'metered_unit' }],
      }),
      'Pro (productIds.pro): Active price must be a fixed catalog price.',
    ],
    [
      'yearly legacy price',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [
          {
            ...(p.prices as Record<string, unknown>[])[0],
            legacy: true,
            type: 'recurring',
            recurring_interval: 'year',
          },
        ],
      }),
      'Pro (productIds.pro): Active price must be a monthly recurring price.',
    ],
    [
      'active price from another product',
      (p: Record<string, unknown>) => ({
        ...p,
        prices: [
          { ...(p.prices as Record<string, unknown>[])[0], product_id: FIXTURE_PRODUCT_IDS.basic },
        ],
      }),
      'Pro (productIds.pro): Active price belongs to another product.',
    ],
  ])('%s is rejected with a product-prefixed issue', async (_name, mutate, issue) => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [productUrl(FIXTURE_PRODUCT_IDS.pro)]: productRoute('pro', mutate),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result).toMatchObject({ success: false, details: { issues: [issue] } });
    expect(unexpectedRequests).toEqual([]);
  });

  test('legacy monthly price is accepted', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [productUrl(FIXTURE_PRODUCT_IDS.basic)]: productRoute('basic', (p) => ({
        ...p,
        prices: [
          {
            ...(p.prices as Record<string, unknown>[])[0],
            legacy: true,
            type: 'recurring',
            recurring_interval: 'month',
          },
        ],
      })),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result).toMatchObject({ success: true, details: { issues: [] } });
  });

  test('archived price history is allowed next to the one active price', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [productUrl(FIXTURE_PRODUCT_IDS.business)]: productRoute('business', (p) => ({
        ...p,
        prices: [
          {
            ...(p.prices as Record<string, unknown>[])[0],
            id: 'old',
            is_archived: true,
            price_amount: 4000,
          },
          ...(p.prices as unknown[]),
        ],
      })),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result.success).toBe(true);
  });

  test.each([
    [401, 'Pro (productIds.pro): Polar rejected the access token.'],
    [403, 'Pro (productIds.pro): The access token cannot read this product.'],
    [404, 'Pro (productIds.pro): Polar could not find this product in the selected environment.'],
    [429, 'Pro (productIds.pro): Polar rate limit reached. Try again later.'],
  ])('product status %i is named with the plan field', async (status, issue) => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [productUrl(FIXTURE_PRODUCT_IDS.pro)]: () =>
        new Response('SENTINEL_PROVIDER_BODY_9c1', { status }),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result.details.issues).toEqual([issue]);
    expectNoSecrets(result, ['SENTINEL_PROVIDER_BODY_9c1']);
  });

  test('product read that echoes another product ID is rejected', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [productUrl(FIXTURE_PRODUCT_IDS.business)]: productRoute('business', (p) => ({
        ...p,
        id: FIXTURE_PRODUCT_IDS.basic,
      })),
    });

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result.details.issues).toEqual([
      'Business (productIds.business): Polar returned a different product.',
    ]);
  });

  test('malformed JSON and malformed price payloads return the static connectivity issue', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({
      ...successRoutes(),
      [orgUrl()]: () => new Response('{not json', { status: 200 }),
    });
    const malformedOrg = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });
    expect(malformedOrg.details.issues).toEqual([ORGANIZATION_CONNECTIVITY_ISSUE]);

    stubPolarFetch({
      ...successRoutes(),
      [productUrl(FIXTURE_PRODUCT_IDS.basic)]: productRoute('basic', (p) => ({
        ...p,
        prices: 'not-an-array',
      })),
    });
    const malformedProduct = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });
    expect(malformedProduct.details.issues).toEqual([
      'Basic (productIds.basic): Polar could not be reached or returned an unexpected response.',
    ]);
  });

  test('network failure returns the static connectivity issue and no secret', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    stubPolarFetch({});

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(result).toMatchObject({
      success: false,
      details: { issues: [ORGANIZATION_CONNECTIVITY_ISSUE] },
    });
    expect(unexpectedRequests).toEqual([orgUrl()]);
    expectNoSecrets(result, [FIXTURE_ACCESS_TOKEN, FIXTURE_WEBHOOK_SECRET]);
  });

  test('request timeout returns the static connectivity issue without retry', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(String(input));
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Provider request timed out.', 'TimeoutError')),
            { once: true }
          );
          controller.abort();
        });
      })
    );

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm(),
    });

    expect(timeout).toHaveBeenCalledWith(8_000);
    expect(requests).toEqual([orgUrl()]);
    expect(result).toMatchObject({
      success: false,
      details: { issues: [ORGANIZATION_CONNECTIVITY_ISSUE] },
    });
  }, 1_500);
});

// ─── Named public API flow ──────────────────────────────────────────────────

describe('payment setup flow', () => {
  test('Save, Test with saved secrets, Enable, and app info run through public APIs', async () => {
    openDeployment();
    const { sessionId } = await seedFullSession(t, 'system_admin');
    const saved = await saveConfig(sessionId);
    stubPolarFetch(successRoutes());
    const beforeTest = await readConfigRow();

    const result = await t.action(api.system.payments.polar.testConfig, {
      sessionId,
      ...makeConfigForm({ accessToken: '', webhookSecret: '' }),
    });

    const afterTest = await readConfigRow();
    expect(result).toEqual({
      success: true,
      message: expect.any(String),
      details: { issues: [] },
    });
    expect(afterTest).toEqual(beforeTest);
    expect(fetchRecords.map((record) => `${record.method} ${record.url}`)).toEqual([
      `GET ${orgUrl()}`,
      `GET ${productUrl(FIXTURE_PRODUCT_IDS.basic)}`,
      `GET ${productUrl(FIXTURE_PRODUCT_IDS.pro)}`,
      `GET ${productUrl(FIXTURE_PRODUCT_IDS.business)}`,
    ]);
    expect(unexpectedRequests).toEqual([]);
    expectNoSecrets(result, [FIXTURE_ACCESS_TOKEN, FIXTURE_WEBHOOK_SECRET]);

    await t.mutation(api.system.payments.polar.toggleEnabled, {
      sessionId,
      enabled: true,
      expectedRevision: saved.revision,
    });
    const info = await t.query(api.appinfo.get, {});

    expect(info.paymentsDetails).toEqual({ status: 'enabled', killSwitchOn: false });
    expect(info.paymentsAvailable).toBe(true);
    expectNoSecrets(info, [FIXTURE_ACCESS_TOKEN, FIXTURE_WEBHOOK_SECRET]);
    const config = await t.query(api.system.payments.polar.getConfig, { sessionId });
    expect(config.config).toMatchObject({
      hasAccessToken: true,
      hasWebhookSecret: true,
      enabled: true,
    });
    expect(config.config).not.toHaveProperty('accessToken');
    expect(config.config).not.toHaveProperty('webhookSecret');
    expect(unexpectedRequests).toEqual([]);
  });
});
