/**
 * Test-only fixtures for the Polar payment specs.
 *
 * Lives outside `convex/` so Convex does not load it as a function module.
 * Values are synthetic. Never use a live Polar credential here.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import type { TestConvex } from 'convex-test';

import type { Doc, Id } from './convex/_generated/dataModel';
import type schema from './convex/schema';
import type { ConfigForm } from './modules/payments/config';

/** Fixed version-4 UUID for the sandbox organization. */
export const FIXTURE_ORGANIZATION_ID = '3c9d7a10-8e2f-4b61-9d0c-7a5e1f2b3c44';

/** Fixed version-4 UUID for a production organization. Used to test scope isolation. */
export const FIXTURE_PRODUCTION_ORGANIZATION_ID = '6e4b2d90-1a3c-4f70-8b5d-9c2e7a1f0d55';

/** Fixed version-4 UUIDs for the three catalog products. */
export const FIXTURE_PRODUCT_IDS = {
  basic: '0e8a3c2f-5d4b-4a6e-9f1c-2b7d8e9f0a11',
  pro: '1f9b4d3e-6c5a-4b7f-8a2d-3c8e9f0b1c22',
  business: '2a0c5e4f-7d6b-4c80-9b3e-4d9f0a1c2d33',
} as const;

/** Synthetic organization access token with the required prefix. */
export const FIXTURE_ACCESS_TOKEN = 'polar_oat_fixture_token_0001';

/** Synthetic Standard Webhooks secret. The suffix decodes to 33 bytes. */
export const FIXTURE_WEBHOOK_SECRET = `whsec_${'A'.repeat(44)}`;

/** Synthetic app origin for the sandbox scope. */
export const FIXTURE_APP_ORIGIN = 'https://app.example.test';

/** Fixed Polar price identifier used by fixture products. */
const FIXTURE_PRICE_ID = '7d1e9a2b-4c3f-4e5a-8b6c-1d2e3f4a5b66';

/** Complete sandbox configuration form. Override fields for each test. */
export function makeConfigForm(overrides: Partial<ConfigForm> = {}): ConfigForm {
  return {
    environment: 'sandbox',
    organizationId: FIXTURE_ORGANIZATION_ID,
    appOrigin: FIXTURE_APP_ORIGIN,
    accessToken: FIXTURE_ACCESS_TOKEN,
    webhookSecret: FIXTURE_WEBHOOK_SECRET,
    productIds: { ...FIXTURE_PRODUCT_IDS },
    ...overrides,
  };
}

/**
 * Seeds a full user and an active session. Returns the session ID and user ID.
 * Business administrators use `accessLevel: 'user'` with the `admin` role name.
 */
export async function seedFullSession(
  t: TestConvex<typeof schema>,
  accessLevel: 'user' | 'system_admin',
  roleNames?: string[]
): Promise<{ sessionId: SessionId; userId: Id<'users'> }> {
  const sessionId = `fixture-${Math.random().toString(36).slice(2)}` as SessionId;
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('users', {
      type: 'full',
      name: 'Fixture User',
      email: `${sessionId}@example.test`,
      accessLevel,
      ...(roleNames ? { roleNames } : {}),
    });
    await ctx.db.insert('sessions', {
      sessionId,
      userId: id,
      createdAt: Date.now(),
      authMethod: 'login_code',
    });
    return id;
  });
  return { sessionId, userId };
}

/** Organization read response with API access enabled. */
export function makeOrganizationResponse(id: string): {
  id: string;
  capabilities: { api_access: boolean };
} {
  return { id, capabilities: { api_access: true } };
}

/** Fixed USD monthly price, as the documented Polar price fields name it. */
export function makeFixedPrice(
  productId: string,
  amountCents: number,
  overrides: Partial<{
    source: 'catalog' | 'ad_hoc';
    amount_type: string;
    price_currency: string;
    is_archived: boolean;
    product_id: string;
    price_amount: number;
  }> = {}
): Record<string, unknown> {
  return {
    created_at: '2026-01-01T00:00:00Z',
    modified_at: null,
    id: FIXTURE_PRICE_ID,
    source: 'catalog',
    amount_type: 'fixed',
    price_currency: 'usd',
    tax_behavior: null,
    is_archived: false,
    product_id: productId,
    price_amount: amountCents,
    ...overrides,
  };
}

/**
 * Product read response for a private, monthly, recurring product with one active catalog price.
 * Tests pass literal amounts so expected prices stay independent of the production catalog.
 */
export function makeProductResponse(
  productId: string,
  organizationId: string,
  amountCents: number
): Record<string, unknown> {
  return {
    id: productId,
    created_at: '2026-01-01T00:00:00Z',
    modified_at: null,
    trial_interval: null,
    trial_interval_count: null,
    name: 'Fixture product',
    description: null,
    visibility: 'private',
    recurring_interval: 'month',
    recurring_interval_count: 1,
    meter_interval: null,
    meter_interval_count: null,
    is_recurring: true,
    is_archived: false,
    organization_id: organizationId,
    metadata: {},
    is_deletable: false,
    prices: [makeFixedPrice(productId, amountCents)],
    benefits: [],
    medias: [],
    attached_custom_fields: [],
  };
}

// ─── Subscription, checkout, and portal fixtures ─────────────────────────────

/** Fixed version-4 UUID for the customer that owns the primary subscription. */
export const FIXTURE_CUSTOMER_ID = '5f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7';

/** Fixed version-4 UUID for the primary subscription. */
export const FIXTURE_SUBSCRIPTION_ID = '6a2d3c4b-5e6f-4071-9b82-a3c4d5e6f708';

/** Distinct version-4 UUIDs for scope and owner isolation tests. */
export const FIXTURE_ALTERNATE_CUSTOMER_ID = '7b3e4d5c-6f70-4182-8c93-b4d5e6f70819';
export const FIXTURE_ALTERNATE_SUBSCRIPTION_ID = '8c4f5e6d-7081-4293-9da4-c5e6f7081920';

/** Version-4 UUID for a product that no plan maps to. */
export const FIXTURE_UNMAPPED_PRODUCT_ID = '9d5a6f7e-8192-43a4-8eb5-d6f708192a31';

/**
 * Fixed receipt clock for deterministic tests. Signed deliveries use timestamps within
 * five minutes of this instant. Tests set it with fake timers for the `Date` object only.
 */
export const FIXTURE_RECEIPT_CLOCK_MS = Date.parse('2026-12-04T12:00:00.000Z');

/**
 * Synthetic signing key for webhook deliveries: 33 zero bytes. Its `whsec_` form is
 * `FIXTURE_WEBHOOK_SECRET`. Tests sign with these raw bytes, not with production decoding.
 */
export const FIXTURE_SIGNING_KEY: Uint8Array<ArrayBuffer> = new Uint8Array(33);

/** Synthetic upstream secret values. Tests assert they never reach a browser or error. */
export const FIXTURE_UPSTREAM_SECRETS = {
  clientSecret: 'SENTINEL_checkout_client_secret',
  portalToken: 'SENTINEL_portal_token',
} as const;

/** Fixture customer-facing URLs for each hosted surface. */
export const FIXTURE_CHECKOUT_URL = 'https://sandbox-api.polar.sh/fixture-checkout-link';
export const FIXTURE_PORTAL_URL = 'https://sandbox.polar.sh/fixture-customer-portal';

/**
 * Creates a checkout response with the selected product and literal cents. Includes
 * upstream secret sentinels so tests can prove they never leave the action boundary.
 */
export function makeCheckoutResponse(
  productId: string,
  organizationId: string,
  amountCents: number
): Record<string, unknown> {
  const product = makeProductResponse(productId, organizationId, amountCents);
  return {
    id: '4b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
    created_at: '2026-12-04T11:00:00Z',
    modified_at: null,
    status: 'open',
    payment_processor: 'stripe',
    client_secret: FIXTURE_UPSTREAM_SECRETS.clientSecret,
    url: FIXTURE_CHECKOUT_URL,
    success_url: 'https://app.example.test/app/billing?checkout=returned',
    return_url: 'https://app.example.test/pricing',
    organization_id: organizationId,
    product_id: productId,
    product,
    amount: amountCents,
    currency: 'usd',
    customer_id: null,
    customer_email: 'fixture-owner@example.test',
    external_customer_id: null,
    metadata: {},
    subscription_id: null,
    allow_trial: false,
  };
}

/** Creates a customer session response for the portal with an upstream token sentinel. */
export function makePortalResponse(
  customerId: string,
  organizationId: string
): Record<string, unknown> {
  return {
    id: '5c8b2d3e-4f50-4b6c-9d7e-8f9a0b1c2d3e',
    created_at: '2026-12-04T11:00:00Z',
    modified_at: null,
    token: FIXTURE_UPSTREAM_SECRETS.portalToken,
    expires_at: '2026-12-04T13:00:00Z',
    return_url: 'https://app.example.test/app/billing',
    customer_portal_url: FIXTURE_PORTAL_URL,
    customer_id: customerId,
    customer: {
      id: customerId,
      organization_id: organizationId,
      created_at: '2026-12-01T00:00:00Z',
      modified_at: null,
      type: 'individual',
      email: 'fixture-owner@example.test',
      external_id: null,
    },
  };
}

/** Options for one synthetic subscription webhook envelope. Every field has a valid default. */
export type SubscriptionEnvelopeOptions = {
  type: string;
  timestamp?: string;
  apiVersion?: string;
  subscriptionId?: string;
  customerId?: string;
  productId?: string;
  organizationId?: string;
  status?: string;
  cancelAtPeriodEnd?: boolean;
  createdAt?: string;
  modifiedAt?: string | null;
  currentPeriodEnd?: string;
  endedAt?: string | null;
  externalUserId?: string | null;
  metadata?: Record<string, unknown>;
  /** Replaces any top-level `data` field after the defaults are built. Use for malformed input. */
  dataOverrides?: Record<string, unknown>;
};

/** Builds a subscription envelope with top-level and embedded IDs, both organizations, and dates. */
export function makeSubscriptionEnvelope(options: SubscriptionEnvelopeOptions): {
  type: string;
  timestamp: string;
  api_version: string;
  data: Record<string, unknown>;
} {
  const subscriptionId = options.subscriptionId ?? FIXTURE_SUBSCRIPTION_ID;
  const customerId = options.customerId ?? FIXTURE_CUSTOMER_ID;
  const productId = options.productId ?? FIXTURE_PRODUCT_IDS.basic;
  const organizationId = options.organizationId ?? FIXTURE_ORGANIZATION_ID;
  const data: Record<string, unknown> = {
    id: subscriptionId,
    created_at: options.createdAt ?? '2026-12-01T10:00:00.000001Z',
    modified_at:
      options.modifiedAt === undefined ? '2026-12-04T11:58:00.000002Z' : options.modifiedAt,
    status: options.status ?? 'active',
    amount: 1000,
    currency: 'usd',
    recurring_interval: 'month',
    recurring_interval_count: 1,
    current_period_start: '2026-12-01T10:00:00Z',
    current_period_end: options.currentPeriodEnd ?? '2027-01-01T10:00:00.500000Z',
    cancel_at_period_end: options.cancelAtPeriodEnd ?? false,
    canceled_at: null,
    started_at: '2026-12-01T10:00:00Z',
    ends_at: null,
    ended_at: options.endedAt === undefined ? null : options.endedAt,
    customer_id: customerId,
    product_id: productId,
    metadata: options.metadata ?? {},
    customer: {
      id: customerId,
      organization_id: organizationId,
      created_at: '2026-12-01T00:00:00Z',
      modified_at: null,
      external_id: options.externalUserId ?? null,
      email: 'fixture-owner@example.test',
      type: 'individual',
    },
    product: {
      id: productId,
      organization_id: organizationId,
      created_at: '2026-01-01T00:00:00Z',
      modified_at: null,
      is_recurring: true,
      is_archived: false,
      recurring_interval: 'month',
      recurring_interval_count: 1,
    },
    ...(options.dataOverrides ?? {}),
  };
  return {
    type: options.type,
    timestamp: options.timestamp ?? '2026-12-04T11:58:00.123456Z',
    api_version: options.apiVersion ?? '2026-10',
    data,
  };
}

/**
 * Signs a raw webhook body with Standard Webhooks HMAC-SHA256 using Web Crypto directly.
 * The signed message is `webhook-id`, `.`, `webhook-timestamp`, `.`, then the raw body bytes.
 */
export async function signPolarRequest(
  rawBody: string | Uint8Array<ArrayBuffer>,
  webhookId: string,
  timestamp: string,
  keyBytes: Uint8Array<ArrayBuffer> = FIXTURE_SIGNING_KEY
): Promise<RequestInit> {
  const body =
    typeof rawBody === 'string' ? new Uint8Array(new TextEncoder().encode(rawBody)) : rawBody;
  const prefix = new Uint8Array(new TextEncoder().encode(`${webhookId}.${timestamp}.`));
  const message = new Uint8Array(prefix.length + body.length);
  message.set(prefix, 0);
  message.set(body, prefix.length);
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
  let binary = '';
  for (const byte of signature) binary += String.fromCharCode(byte);
  return {
    method: 'POST',
    headers: {
      'webhook-id': webhookId,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${btoa(binary)}`,
      'content-type': 'application/json',
    },
    body,
  };
}

/**
 * Inserts a complete, enabled Polar configuration row for the sandbox scope.
 * Use `overrides` for scope, enabled state, or product changes. Returns the row ID.
 */
export async function seedEnabledConfig(
  t: TestConvex<typeof schema>,
  configuredBy: Id<'users'>,
  overrides: Partial<Doc<'payment_providerConfigs'>> = {}
): Promise<Id<'payment_providerConfigs'>> {
  return t.run(async (ctx) =>
    ctx.db.insert('payment_providerConfigs', {
      provider: 'polar',
      environment: 'sandbox',
      organizationId: FIXTURE_ORGANIZATION_ID,
      appOrigin: FIXTURE_APP_ORIGIN,
      accessToken: FIXTURE_ACCESS_TOKEN,
      webhookSecret: FIXTURE_WEBHOOK_SECRET,
      productIds: { ...FIXTURE_PRODUCT_IDS },
      enabled: true,
      configuredBy,
      configuredAt: FIXTURE_RECEIPT_CLOCK_MS,
      revision: 1,
      ...overrides,
    })
  );
}
