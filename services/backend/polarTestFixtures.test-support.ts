/**
 * Test-only fixtures for the Polar payment specs.
 *
 * Lives outside `convex/` so Convex does not load it as a function module.
 * Values are synthetic. Never use a live Polar credential here.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import type { TestConvex } from 'convex-test';

import type { Id } from './convex/_generated/dataModel';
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
