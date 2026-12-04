/**
 * Polar REST adapter. Owns the API version, the allowed hosts, and safe response handling.
 *
 * This module has no database or session access. Callers authenticate and load the saved
 * configuration first. Provider errors become static, field-named issues. Response bodies
 * and raw exceptions never leave this module.
 */
import type { ErrorDetails } from '@workspace/shared/domain/errors';

import type { CheckoutInspection, HostedCheckout } from './adapter';
import { PAYMENT_PLAN_KEYS } from './config';
import type { ActivePaymentsConfig, NormalizedConfig } from './config';
import {
  PAYMENT_CURRENCY,
  PAYMENT_INTERVAL,
  PAYMENT_INTERVAL_COUNT,
  PAYMENT_PLANS,
} from '../../config/paymentPlans';
import type { PaymentPlanKey } from '../../config/paymentPlans';
import { appError } from '../errors/appError';

/** Polar API version pinned for every request. */
const POLAR_VERSION = '2026-10';

/** One deadline per request. It covers the fetch and reading the JSON body. */
const REQUEST_DEADLINE_MS = 8_000;

/** Fixed API bases. The environment selects the base, and callers never pass a URL. */
const API_BASE_URLS = {
  sandbox: 'https://sandbox-api.polar.sh/v1',
  production: 'https://api.polar.sh/v1',
} as const;

const CONNECTIVITY_ISSUE = 'Polar could not be reached or returned an unexpected response.';

const ORGANIZATION_CONNECTIVITY_ISSUE = `organizationId: ${CONNECTIVITY_ISSUE}`;

/** Result of a credential Test. `issues` holds static, field-named strings. */
export type TestResult = { success: boolean; message: string; details: { issues: string[] } };

/** Fields the read-only Test needs from the normalized configuration. */
export type PolarTestConfig = Pick<
  NormalizedConfig,
  'environment' | 'organizationId' | 'accessToken' | 'productIds'
>;

type GetOutcome = { ok: true; body: unknown } | { ok: false; status: number | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Issues one GET with the pinned headers, no redirects, and one deadline.
 * Reads the body only for HTTP 200. Other statuses are not consumed. There are no retries.
 */
async function getPolar(
  config: Pick<PolarTestConfig, 'environment' | 'accessToken'>,
  path: string
): Promise<GetOutcome> {
  try {
    const response = await fetch(`${API_BASE_URLS[config.environment]}${path}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        'Polar-Version': POLAR_VERSION,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_DEADLINE_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status };
    }
    return { ok: true, body: (await response.json()) as unknown };
  } catch {
    return { ok: false, status: null };
  }
}

/** Static organization issues for each provider status that has a named cause. */
const ORGANIZATION_STATUS_ISSUES: Record<number, string> = {
  401: 'accessToken: Polar rejected the access token.',
  403: 'accessToken: The access token lacks the required scope or access.',
  404: 'organizationId: Polar could not find this organization in the selected environment.',
  429: 'accessToken: Polar rate limit reached. Try again later.',
};

/** Static product messages for each provider status that has a named cause. */
const PRODUCT_STATUS_MESSAGES: Record<number, string> = {
  401: 'Polar rejected the access token.',
  403: 'The access token cannot read this product.',
  404: 'Polar could not find this product in the selected environment.',
  429: 'Polar rate limit reached. Try again later.',
};

function organizationIssue(status: number | null): string {
  return (status !== null && ORGANIZATION_STATUS_ISSUES[status]) || ORGANIZATION_CONNECTIVITY_ISSUE;
}

function productPrefix(key: PaymentPlanKey): string {
  return `${PAYMENT_PLANS[key].name} (productIds.${key})`;
}

function productStatusIssue(key: PaymentPlanKey, status: number | null): string {
  const message = (status !== null && PRODUCT_STATUS_MESSAGES[status]) || CONNECTIVITY_ISSUE;
  return `${productPrefix(key)}: ${message}`;
}

/** Checks the organization body. Returns an issue string, or null when the organization is usable. */
// fallow-ignore-next-line complexity
function organizationProblem(body: unknown, organizationId: string): string | null {
  if (!isRecord(body)) return ORGANIZATION_CONNECTIVITY_ISSUE;
  const { id, capabilities } = body;
  if (
    typeof id !== 'string' ||
    !isRecord(capabilities) ||
    typeof capabilities.api_access !== 'boolean'
  ) {
    return ORGANIZATION_CONNECTIVITY_ISSUE;
  }
  if (id !== organizationId) return 'organizationId: Polar returned a different organization.';
  if (!capabilities.api_access) {
    return 'organizationId: API access is disabled for this organization.';
  }
  return null;
}

/** Checks whether a price is a legacy price. Legacy markers are present on it. */
function hasLegacyMarkers(price: Record<string, unknown>): boolean {
  return (
    price.legacy !== undefined || price.type !== undefined || price.recurring_interval !== undefined
  );
}

function isMonthlyLegacyPrice(price: Record<string, unknown>): boolean {
  return (
    price.legacy === true &&
    price.type === 'recurring' &&
    price.recurring_interval === PAYMENT_INTERVAL
  );
}

/** Checks the product fields that describe the plan: identity, visibility, and billing interval. */
// fallow-ignore-next-line complexity
function productShapeProblem(
  body: Record<string, unknown>,
  productId: string,
  organizationId: string
): string | null {
  if (body.id !== productId || body.organization_id !== organizationId) {
    return 'Polar returned a different product.';
  }
  if (typeof body.is_archived !== 'boolean' || typeof body.is_recurring !== 'boolean') {
    return CONNECTIVITY_ISSUE;
  }
  if (body.is_archived) return 'Product is archived.';
  if (body.visibility === 'draft') return 'Product is a draft. Make it public or private.';
  if (body.visibility !== 'public' && body.visibility !== 'private') {
    return 'Product visibility is not supported.';
  }
  if (body.is_recurring !== true) return 'Product must be recurring.';
  if (
    body.recurring_interval !== PAYMENT_INTERVAL ||
    body.recurring_interval_count !== PAYMENT_INTERVAL_COUNT
  ) {
    return 'Product must bill once per month.';
  }
  return null;
}

/**
 * Checks the single active price against the catalog plan. Archived prices are history
 * and are ignored. Any other unarchived price is an extra live price and is rejected.
 */
// fallow-ignore-next-line complexity
function activePriceProblem(
  prices: unknown[],
  productId: string,
  key: PaymentPlanKey
): string | null {
  if (!prices.every((price) => isRecord(price) && typeof price.is_archived === 'boolean')) {
    return CONNECTIVITY_ISSUE;
  }
  const activePrices = (prices as Record<string, unknown>[]).filter(
    (price) => price.is_archived === false
  );
  const active = activePrices[0];
  if (activePrices.length !== 1 || !active) return 'Product must have exactly one active price.';
  if (active.source !== 'catalog' || active.amount_type !== 'fixed') {
    return 'Active price must be a fixed catalog price.';
  }
  if (active.price_currency !== PAYMENT_CURRENCY) return 'Active price must use USD.';
  if (active.price_amount !== PAYMENT_PLANS[key].amountCents) {
    return 'Active price amount does not match the plan.';
  }
  if (hasLegacyMarkers(active) && !isMonthlyLegacyPrice(active)) {
    return 'Active price must be a monthly recurring price.';
  }
  if (active.product_id !== productId) return 'Active price belongs to another product.';
  return null;
}

/**
 * Checks one product body against the catalog plan. Returns the first failing rule,
 * or null when the product matches. Field names are kept in the messages.
 */
function productProblem(
  body: unknown,
  productId: string,
  organizationId: string,
  key: PaymentPlanKey
): string | null {
  if (!isRecord(body) || !Array.isArray(body.prices)) return CONNECTIVITY_ISSUE;
  return (
    productShapeProblem(body, productId, organizationId) ??
    activePriceProblem(body.prices, productId, key)
  );
}

/** Reads and checks one product. Returns zero or one issue, prefixed with the plan field. */
async function checkProduct(config: PolarTestConfig, key: PaymentPlanKey): Promise<string[]> {
  const productId = config.productIds[key];
  const outcome = await getPolar(config, `/products/${encodeURIComponent(productId)}`);
  if (!outcome.ok) return [productStatusIssue(key, outcome.status)];
  const problem = productProblem(outcome.body, productId, config.organizationId, key);
  return problem ? [`${productPrefix(key)}: ${problem}`] : [];
}

/**
 * Verifies the saved credentials with read-only requests.
 *
 * Reads the organization first. Product reads run only after that succeeds. They run
 * concurrently and report issues in catalog order. No write request is sent.
 */
export async function testPolarConfig(config: PolarTestConfig): Promise<TestResult> {
  const organization = await getPolar(
    config,
    `/organizations/${encodeURIComponent(config.organizationId)}`
  );
  if (!organization.ok) {
    return failure([organizationIssue(organization.status)]);
  }
  const organizationFault = organizationProblem(organization.body, config.organizationId);
  if (organizationFault) return failure([organizationFault]);

  const perProduct = await Promise.all(PAYMENT_PLAN_KEYS.map((key) => checkProduct(config, key)));
  const issues = perProduct.flat();
  if (issues.length > 0) return failure(issues);
  return {
    success: true,
    message: 'Polar accepted the organization and all three products.',
    details: { issues: [] },
  };
}

function failure(issues: string[]): TestResult {
  return {
    success: false,
    message: 'Polar configuration has issues. Check the named fields.',
    details: { issues },
  };
}

// ─── Session operations: hosted checkout and customer portal ────────────────

/** Fields a session operation reads from the normalized configuration. */
type SessionConfig = Pick<
  NormalizedConfig,
  'environment' | 'organizationId' | 'accessToken' | 'appOrigin'
>;

/** Checkout needs only the selected plan's product ID. Other plans are absent. */
type CheckoutConfig = SessionConfig & { productIds: Partial<Record<PaymentPlanKey, string>> };

/** Longest Retry-After wait reported to a caller, in milliseconds. */
const MAX_RETRY_AFTER_MS = 3_600_000;

/** Provider failure reasons. Each maps to one static message. */
type ProviderReason =
  'provider_configuration' | 'provider_response' | 'provider_unavailable' | 'provider_rate_limited';

const PROVIDER_MESSAGES: Record<ProviderReason, string> = {
  provider_configuration: 'Payment provider rejected the saved configuration.',
  provider_response: 'Payment provider returned an unexpected response.',
  provider_unavailable: 'Payment provider is unavailable. Try again later.',
  provider_rate_limited: 'Payment provider rate limit reached. Try again later.',
};

/** Result of one POST attempt. Bodies of rejected responses are never kept. */
type PostOutcome =
  | { kind: 'ok'; body: Record<string, unknown> }
  | { kind: 'status'; status: number; retryAfter: string | null }
  | { kind: 'malformed' }
  | { kind: 'unreachable' };

/**
 * Sends one JSON POST with the pinned headers, no redirects, and one deadline.
 * Reads the body only for HTTP 201, inside the transport catch. Parses it afterwards.
 */
// fallow-ignore-next-line complexity
async function sendPost(
  config: Pick<SessionConfig, 'environment' | 'accessToken'>,
  path: string,
  payload: Record<string, unknown>
): Promise<PostOutcome> {
  let text: string;
  try {
    const response = await fetch(`${API_BASE_URLS[config.environment]}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        'Polar-Version': POLAR_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_DEADLINE_MS),
    });
    if (response.status !== 201) {
      await response.body?.cancel().catch(() => undefined);
      return {
        kind: 'status',
        status: response.status,
        retryAfter: response.headers.get('Retry-After'),
      };
    }
    text = await response.text();
  } catch {
    return { kind: 'unreachable' };
  }
  try {
    const body = JSON.parse(text) as unknown;
    return isRecord(body) ? { kind: 'ok', body } : { kind: 'malformed' };
  } catch {
    return { kind: 'malformed' };
  }
}

/** Parses Retry-After delta seconds. Only digits count. The result is capped at one hour. */
function retryAfterMs(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  return Math.min(Number(value) * 1000, MAX_RETRY_AFTER_MS);
}

/** Returns a static `INTERNAL_ERROR` for one provider reason. Details hold no provider data. */
function providerError(reason: ProviderReason, retryAfter?: number) {
  const details: ErrorDetails = { reason };
  if (retryAfter !== undefined) details.retryAfterMs = retryAfter;
  return appError('INTERNAL_ERROR', PROVIDER_MESSAGES[reason], details);
}

/** Maps provider statuses to safe errors; checkout 404 means the configured product ID drifted. */
// fallow-ignore-next-line complexity
function genericStatusError(outcome: PostOutcome) {
  if (outcome.kind === 'unreachable') return providerError('provider_unavailable');
  if (outcome.kind !== 'status') return providerError('provider_response');
  const { status, retryAfter } = outcome;
  if (status === 401 || status === 403 || status === 404 || status === 400 || status === 422) {
    return providerError('provider_configuration');
  }
  if (status === 429) return providerError('provider_rate_limited', retryAfterMs(retryAfter));
  if (status >= 500) return providerError('provider_unavailable');
  return providerError('provider_response');
}

/**
 * Accepts only HTTPS hosted URLs on `polar.sh` or one of its subdomains, with no userinfo.
 * Returns the original value when it is safe, or null.
 */
// fallow-ignore-next-line complexity
function hostedUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname;
  const onPolar = host === 'polar.sh' || host.endsWith('.polar.sh');
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  return onPolar ? value : null;
}

/** Checks the checkout body against the configuration and the single selected plan. */
// fallow-ignore-next-line complexity
function checkoutUrl(
  body: Record<string, unknown>,
  config: SessionConfig,
  key: PaymentPlanKey,
  productId: string
): string | null {
  const product = body.product;
  if (!isRecord(product)) return null;
  const matches =
    body.organization_id === config.organizationId &&
    body.product_id === productId &&
    body.amount === PAYMENT_PLANS[key].amountCents &&
    body.currency === PAYMENT_CURRENCY &&
    product.id === productId &&
    product.organization_id === config.organizationId &&
    product.recurring_interval === PAYMENT_INTERVAL &&
    product.recurring_interval_count === PAYMENT_INTERVAL_COUNT;
  return matches ? hostedUrl(body.url) : null;
}

/** Checks the customer session body. The customer must match the request and the organization. */
function portalUrl(
  body: Record<string, unknown>,
  config: SessionConfig,
  customerId: string
): string | null {
  const customer = body.customer;
  if (!isRecord(customer)) return null;
  const matches =
    body.customer_id === customerId && customer.organization_id === config.organizationId;
  return matches ? hostedUrl(body.customer_portal_url) : null;
}

/**
 * Creates one hosted checkout for the selected plan. The product, price, and customer
 * come from server-owned values. Returns only the URL. Makes one provider attempt.
 */
export async function createPolarCheckout(
  config: CheckoutConfig,
  input: { planKey: PaymentPlanKey; userId: string; email: string }
): Promise<{ url: string }> {
  const hosted = await createPolarHostedCheckout(config, input);
  return { url: hosted.url };
}

/** Creates a Polar checkout and returns the durable provider ID and expiry. */
export async function createPolarHostedCheckout(
  config: CheckoutConfig,
  input: { planKey: PaymentPlanKey; userId: string; email: string }
): Promise<HostedCheckout> {
  const productId = config.productIds[input.planKey];
  if (!productId) throw new Error('Checkout product is missing for the selected plan.');
  const outcome = await sendPost(config, '/checkouts/', {
    products: [productId],
    customer_email: input.email,
    external_customer_id: input.userId,
    metadata: { userId: input.userId },
    success_url: `${config.appOrigin}/app/billing?checkout=returned`,
    return_url: `${config.appOrigin}/pricing`,
    allow_trial: false,
    allow_discount_codes: false,
  });
  if (outcome.kind !== 'ok') throw genericStatusError(outcome);
  const url = checkoutUrl(outcome.body, config, input.planKey, productId);
  if (!url) throw providerError('provider_response');
  const checkoutId = outcome.body.id;
  if (typeof checkoutId !== 'string' || checkoutId.length === 0 || checkoutId.length > 100) {
    throw providerError('provider_response');
  }
  const parsedExpiry = typeof outcome.body.expires_at === 'string'
    ? Date.parse(outcome.body.expires_at)
    : Number.NaN;
  return {
    url,
    checkoutId,
    expiresAt: Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 24 * 60 * 60 * 1000,
  };
}

/** Reads a Polar checkout and fails closed when its identity or state cannot be verified. */
export async function readPolarCheckout(
  config: ActivePaymentsConfig,
  input: { checkoutId: string; userId: string; catalogId: string }
): Promise<CheckoutInspection> {
  const response = await getPolar(config, `/checkouts/${encodeURIComponent(input.checkoutId)}`);
  if (!response.ok || !isRecord(response.body)) return { kind: 'pending' };
  const body = response.body;
  if (
    body.id !== input.checkoutId ||
    body.organization_id !== config.organizationId ||
    body.product_id !== input.catalogId ||
    body.external_customer_id !== input.userId
  ) return { kind: 'pending' };
  if (body.status === 'open') {
    const url = hostedUrl(body.url);
    return url ? { kind: 'open', url } : { kind: 'pending' };
  }
  if ((body.status === 'expired' || body.status === 'failed') && body.subscription_id == null) {
    return { kind: 'not_payable' };
  }
  if (body.status === 'succeeded' && typeof body.subscription_id === 'string') {
    return { kind: 'completed', subscriptionId: body.subscription_id };
  }
  return { kind: 'pending' };
}

/**
 * Creates one customer portal session for the reconciled customer. Returns only the URL.
 * A 404 means the customer is missing at the provider. A 409 is a provider conflict.
 */
// fallow-ignore-next-line complexity
export async function createPolarCustomerSession(
  config: SessionConfig,
  input: { customerId: string }
): Promise<{ url: string }> {
  const outcome = await sendPost(config, '/customer-sessions/', {
    customer_id: input.customerId,
    return_url: `${config.appOrigin}/app/billing`,
  });
  if (outcome.kind === 'status' && outcome.status === 404) {
    throw appError('NOT_FOUND', 'Billing account was not found.', {
      reason: 'billing_customer_missing',
    });
  }
  if (outcome.kind === 'status' && outcome.status === 409) {
    throw appError('CONFLICT', 'Billing is not available right now. Try again later.', {
      reason: 'provider_conflict',
    });
  }
  if (outcome.kind !== 'ok') throw genericStatusError(outcome);
  const url = portalUrl(outcome.body, config, input.customerId);
  if (!url) throw providerError('provider_response');
  return { url };
}
