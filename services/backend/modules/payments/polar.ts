/**
 * Polar REST adapter. Owns the API version, the allowed hosts, and safe response handling.
 *
 * This module has no database or session access. Callers authenticate and load the saved
 * configuration first. Provider errors become static, field-named issues. Response bodies
 * and raw exceptions never leave this module.
 */
import { PAYMENT_PLAN_KEYS, type NormalizedConfig } from './config';
import {
  PAYMENT_CURRENCY,
  PAYMENT_INTERVAL,
  PAYMENT_INTERVAL_COUNT,
  PAYMENT_PLANS,
} from '../../config/paymentPlans';
import type { PaymentPlanKey } from '../../config/paymentPlans';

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
