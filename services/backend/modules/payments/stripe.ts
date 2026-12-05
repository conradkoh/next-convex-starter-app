import type { ErrorDetails } from '@workspace/shared/domain/errors';

import type { CheckoutInspection, HostedCheckout } from './adapter';
import { PAYMENT_PLAN_KEYS } from './config';
import type { ActivePaymentsConfig, NormalizedConfig } from './config';
import type { TestResult } from './polar';
import type { StripeNotice, StripeRawStatus, StripeSnapshot } from './stripeWebhook';
import { readBoundedStream } from './webhookBody';
import { PAYMENT_PLANS, type PaymentPlanKey } from '../../config/paymentPlans';
import { appError } from '../errors/appError';

const STRIPE_API_BASE = 'https://api.stripe.com';
export const STRIPE_VERSION = '2026-11-18.endive';

type StripeResponse = { ok: true; body: unknown } | { ok: false; status: number | null };

type SendOutcome =
  | { kind: 'ok'; body: Record<string, unknown> }
  | { kind: 'status'; status: number; retryAfter: string | null; errorBody?: string }
  | { kind: 'malformed' }
  | { kind: 'unreachable' };

const RETRY_AFTER_MAX_MS = 3_600_000;

async function readBodyPrefix(response: Response, limit: number): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length <= limit) {
      const { done, value } = await reader.read();
      if (done) return text;
      text += decoder.decode(value, { stream: true });
      if (text.length > limit) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function readBoundedText(response: Response, limit: number): Promise<string | undefined> {
  const result = await readBoundedStream(response.body, limit);
  if (result === 400 || result === 413) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(result);
  } catch {
    return undefined;
  }
}

function retryAfterMs(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  return Math.min(Number(value) * 1000, RETRY_AFTER_MAX_MS);
}

function stripeError(
  reason:
    | 'provider_configuration'
    | 'provider_response'
    | 'provider_unavailable'
    | 'provider_rate_limited',
  retryAfter?: number
) {
  const messages = {
    provider_configuration: 'Payment provider rejected the saved configuration.',
    provider_response: 'Payment provider returned an unexpected response.',
    provider_unavailable: 'Payment provider is unavailable. Try again later.',
    provider_rate_limited: 'Payment provider rate limit reached. Try again later.',
  } as const;
  const details: ErrorDetails = { reason };
  if (retryAfter !== undefined) details.retryAfterMs = retryAfter;
  return appError('INTERNAL_ERROR', messages[reason], details);
}

/** Sends one bounded Stripe request. Provider response text never leaves this module. */
// fallow-ignore-next-line complexity
async function sendStripe(
  method: 'GET' | 'POST',
  path: string,
  key: string,
  form?: URLSearchParams,
  extraHeaders: Record<string, string> = {},
  signal?: AbortSignal
): Promise<SendOutcome> {
  let response: Response;
  try {
    response = await fetch(`${STRIPE_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        'Stripe-Version': STRIPE_VERSION,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...extraHeaders,
      },
      ...(form ? { body: form.toString() } : {}),
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(8000),
    });
  } catch {
    return { kind: 'unreachable' };
  }
  if (response.status !== 200) {
    const retryAfter = response.headers.get('Retry-After');
    if ((response.status === 400 || response.status === 404) && method === 'POST') {
      const errorBody = await readBodyPrefix(response, 16 * 1024);
      return {
        kind: 'status',
        status: response.status,
        retryAfter,
        ...(errorBody !== undefined ? { errorBody } : {}),
      };
    }
    await response.body?.cancel().catch(() => undefined);
    return { kind: 'status', status: response.status, retryAfter };
  }
  try {
    const bodyText = await readBoundedText(response, 512 * 1024);
    if (bodyText === undefined) return { kind: 'malformed' };
    const body: unknown = JSON.parse(bodyText);
    return body && typeof body === 'object' && !Array.isArray(body)
      ? { kind: 'ok', body: body as Record<string, unknown> }
      : { kind: 'malformed' };
  } catch {
    return { kind: 'malformed' };
  }
}

/** Re-read the signed subscription pointer and account under one shared five-second budget. */
// fallow-ignore-next-line complexity
export async function readStripeSubscriptionSnapshot(
  config: ActivePaymentsConfig,
  notice: StripeNotice,
  knownPriceFallback?: string
): Promise<
  { kind: 'snapshot'; snapshot: StripeSnapshot } | { kind: 'unmatched' } | { kind: 'retryable' }
> {
  const signal = AbortSignal.timeout(5000);
  const [subscription, account] = await Promise.all([
    sendStripe(
      'GET',
      `/v1/subscriptions/${encodeURIComponent(notice.subscriptionId)}`,
      config.accessToken,
      undefined,
      {},
      signal
    ),
    sendStripe('GET', '/v1/account', config.accessToken, undefined, {}, signal),
  ]);
  if (subscription.kind !== 'ok' || account.kind !== 'ok') return { kind: 'retryable' };
  if (account.body.object !== 'account' || account.body.id !== config.organizationId)
    return { kind: 'retryable' };
  const decoded = decodeStripeSubscription(subscription.body, {
    subscriptionId: notice.subscriptionId,
    customerId: notice.customerId,
    environment: config.environment,
    priceIds: config.productIds,
    knownPriceFallback,
  });
  if (!decoded) return { kind: 'retryable' };
  if ('kind' in decoded) return { kind: 'unmatched' };
  if (notice.hint) {
    if (
      notice.hint.metadataUserId !== undefined &&
      decoded.metadataUserId !== notice.hint.metadataUserId
    )
      return { kind: 'unmatched' };
    if (
      notice.hint.clientReferenceId !== undefined &&
      decoded.metadataUserId !== notice.hint.clientReferenceId
    )
      return { kind: 'unmatched' };
    if (notice.customerId !== decoded.customerId) return { kind: 'unmatched' };
  }
  if (
    notice.type === 'customer.subscription.deleted' &&
    decoded.rawStatus !== 'canceled' &&
    decoded.rawStatus !== 'incomplete_expired'
  )
    return { kind: 'retryable' };
  return { kind: 'snapshot', snapshot: decoded };
}

function mappedStripeError(result: SendOutcome): Error {
  if (result.kind === 'unreachable') return stripeError('provider_unavailable');
  if (result.kind === 'malformed') return stripeError('provider_response');
  if (result.kind === 'ok') return stripeError('provider_response');
  if (result.status === 409)
    return appError('CONFLICT', 'Billing is not available right now. Try again later.', {
      reason: 'provider_conflict',
    });
  if ([400, 401, 403, 404, 422].includes(result.status))
    return stripeError('provider_configuration');
  if (result.status === 429)
    return stripeError('provider_rate_limited', retryAfterMs(result.retryAfter));
  if (result.status >= 500 || result.status === 424) return stripeError('provider_unavailable');
  return stripeError('provider_response');
}

function safeStripeUrl(value: unknown, hostname: string): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hostname !== hostname ||
      (url.port && url.port !== '443')
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

function accountMatches(body: Record<string, unknown>, config: ActivePaymentsConfig): boolean {
  return body.object === 'account' && body.id === config.organizationId;
}

async function requireStripeAccount(config: ActivePaymentsConfig): Promise<void> {
  const result = await sendStripe('GET', '/v1/account', config.accessToken);
  if (result.kind !== 'ok') throw mappedStripeError(result);
  if (!accountMatches(result.body, config)) throw stripeError('provider_configuration');
}

function encodedForm(entries: [string, string][]): URLSearchParams {
  const form = new URLSearchParams();
  for (const [key, value] of entries) form.append(key, value);
  return form;
}

// fallow-ignore-next-line complexity
function checkoutMatches(
  body: Record<string, unknown>,
  config: ActivePaymentsConfig,
  input: { userId: string; catalogId: string; planKey: PaymentPlanKey }
): boolean {
  const lineItems = body.line_items;
  if (
    !lineItems ||
    typeof lineItems !== 'object' ||
    !Array.isArray((lineItems as { data?: unknown }).data)
  )
    return false;
  const data = (lineItems as { data: unknown[] }).data;
  if (data.length !== 1 || !data[0] || typeof data[0] !== 'object') return false;
  const item = data[0] as Record<string, unknown>;
  const price = item.price;
  if (!price || typeof price !== 'object') return false;
  const priceObj = price as Record<string, unknown>;
  const recurring = priceObj.recurring;
  if (!recurring || typeof recurring !== 'object') return false;
  const expectedAmount = PAYMENT_PLANS[input.planKey].amountCents;
  return (
    body.object === 'checkout.session' &&
    typeof body.id === 'string' &&
    body.id.startsWith('cs_') &&
    body.mode === 'subscription' &&
    body.livemode === (config.environment === 'production') &&
    body.client_reference_id === input.userId &&
    priceObj.id === input.catalogId &&
    item.quantity === 1 &&
    body.amount_total === expectedAmount &&
    body.amount_subtotal === expectedAmount &&
    body.currency === 'usd' &&
    (recurring as Record<string, unknown>).interval === 'month' &&
    (recurring as Record<string, unknown>).interval_count === 1
  );
}

/** Creates a Stripe subscription checkout after verifying the configured account. */
export async function createStripeCheckout(
  config: ActivePaymentsConfig,
  input: { planKey: PaymentPlanKey; userId: string; email: string; attemptId: string }
): Promise<HostedCheckout> {
  await requireStripeAccount(config);
  const catalogId = config.productIds[input.planKey];
  if (!catalogId) throw new Error('Checkout price is missing for the selected plan.');
  const form = encodedForm([
    ['mode', 'subscription'],
    ['line_items[0][price]', catalogId],
    ['line_items[0][quantity]', '1'],
    ['customer_email', input.email],
    ['client_reference_id', input.userId],
    ['metadata[userId]', input.userId],
    ['subscription_data[metadata][userId]', input.userId],
    ['success_url', `${config.appOrigin}/app/billing?checkout=returned`],
    ['cancel_url', `${config.appOrigin}/pricing`],
    ['allow_promotion_codes', 'false'],
    ['adaptive_pricing[enabled]', 'false'],
    ['expires_at', String(Math.floor(Date.now() / 1000) + 2700)],
    ['expand[]', 'line_items'],
  ]);
  const result = await sendStripe('POST', '/v1/checkout/sessions', config.accessToken, form, {
    'Idempotency-Key': input.attemptId,
  });
  if (result.kind !== 'ok') throw mappedStripeError(result);
  const url = safeStripeUrl(result.body.url, 'checkout.stripe.com');
  if (
    !checkoutMatches(result.body, config, {
      userId: input.userId,
      catalogId,
      planKey: input.planKey,
    }) ||
    !url ||
    typeof result.body.expires_at !== 'number'
  ) {
    throw stripeError('provider_response');
  }
  return { url, checkoutId: result.body.id as string, expiresAt: result.body.expires_at * 1000 };
}

/** Re-reads one checkout and returns only verified payable or terminal states. */
export async function readStripeCheckout(
  config: ActivePaymentsConfig,
  input: { checkoutId: string; userId: string; catalogId: string; planKey: PaymentPlanKey }
): Promise<CheckoutInspection> {
  const result = await sendStripe(
    'GET',
    `/v1/checkout/sessions/${encodeURIComponent(input.checkoutId)}?expand[]=line_items`,
    config.accessToken
  );
  if (!isVerifiedCheckout(result, config, input)) return { kind: 'pending' };
  return inspectStripeCheckout(result.body);
}

function isVerifiedCheckout(
  result: SendOutcome,
  config: ActivePaymentsConfig,
  input: { checkoutId: string; userId: string; catalogId: string; planKey: PaymentPlanKey }
): result is Extract<SendOutcome, { kind: 'ok' }> {
  return (
    result.kind === 'ok' &&
    checkoutMatches(result.body, config, input) &&
    result.body.id === input.checkoutId
  );
}

function inspectStripeCheckout(body: Record<string, unknown>): CheckoutInspection {
  const url = safeStripeUrl(body.url, 'checkout.stripe.com');
  if (body.status === 'open' && url && !hasRecoveryLink(body)) return { kind: 'open', url };
  if (body.status === 'expired' && body.subscription == null) return { kind: 'not_payable' };
  const subscriptionId = checkoutSubscriptionId(body.subscription);
  if (
    body.status === 'complete' &&
    typeof subscriptionId === 'string' &&
    subscriptionId.startsWith('sub_')
  )
    return { kind: 'completed', subscriptionId };
  return { kind: 'pending' };
}

function hasRecoveryLink(body: Record<string, unknown>): boolean {
  return (
    (body.after_expiration as { recovery?: { enabled?: unknown } } | undefined)?.recovery
      ?.enabled === true
  );
}

function checkoutSubscriptionId(subscription: unknown): unknown {
  if (typeof subscription === 'string') return subscription;
  return subscription && typeof subscription === 'object'
    ? (subscription as { id?: unknown }).id
    : null;
}

function isMissingCustomer(result: Extract<SendOutcome, { kind: 'status' }>): boolean {
  if ((result.status !== 400 && result.status !== 404) || !result.errorBody) return false;
  try {
    const parsed = JSON.parse(result.errorBody) as { error?: { code?: unknown; param?: unknown } };
    return parsed.error?.code === 'resource_missing' && parsed.error.param === 'customer';
  } catch {
    return false;
  }
}

/** Creates a Stripe portal session for the saved customer in the owning account. */
export async function createStripeCustomerSession(
  config: ActivePaymentsConfig,
  input: { customerId: string }
): Promise<{ url: string }> {
  await requireStripeAccount(config);
  const result = await sendStripe(
    'POST',
    '/v1/billing_portal/sessions',
    config.accessToken,
    encodedForm([
      ['customer', input.customerId],
      ['return_url', `${config.appOrigin}/app/billing`],
    ])
  );
  if (result.kind === 'status' && isMissingCustomer(result))
    throw appError('NOT_FOUND', 'Billing account was not found.', {
      reason: 'billing_customer_missing',
    });
  if (result.kind !== 'ok') throw mappedStripeError(result);
  const url = safeStripeUrl(result.body.url, 'billing.stripe.com');
  if (
    result.body.object !== 'billing_portal.session' ||
    result.body.customer !== input.customerId ||
    result.body.livemode !== (config.environment === 'production') ||
    !url
  )
    throw stripeError('provider_response');
  return { url };
}

async function getStripe(path: string, key: string): Promise<StripeResponse> {
  try {
    const response = await fetch(`${STRIPE_API_BASE}${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_VERSION },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status };
    }
    try {
      return { ok: true, body: await response.json() };
    } catch {
      return { ok: false, status: null };
    }
  } catch {
    return { ok: false, status: null };
  }
}

type StripePrice = {
  id?: unknown;
  livemode?: unknown;
  active?: unknown;
  type?: unknown;
  billing_scheme?: unknown;
  unit_amount?: unknown;
  currency?: unknown;
  recurring?: { interval?: unknown; interval_count?: unknown; usage_type?: unknown };
};

function issue(field: string, message: string): string {
  return `${field}: ${message}`;
}

function statusIssue(status: number | null, field: string, providerLabel = 'Stripe'): string {
  if (status === 401) return issue(field, `${providerLabel} secret key is invalid or expired.`);
  if (status === 403)
    return issue(field, `${providerLabel} secret key does not have access to this resource.`);
  if (status === 404) return issue(field, `${providerLabel} resource was not found.`);
  if (status === 429) return issue(field, `${providerLabel} rate limit reached. Try again later.`);
  return issue(field, `Could not connect to ${providerLabel}. Try again later.`);
}

// fallow-ignore-next-line complexity
function validPrice(body: unknown, id: string, environment: string, key: PaymentPlanKey): boolean {
  if (!body || typeof body !== 'object') return false;
  const price = body as StripePrice;
  return (
    price.id === id &&
    price.livemode === (environment === 'production') &&
    price.active === true &&
    price.type === 'recurring' &&
    price.billing_scheme === 'per_unit' &&
    Number.isInteger(price.unit_amount) &&
    price.unit_amount === PAYMENT_PLANS[key].amountCents &&
    price.currency === 'usd' &&
    price.recurring?.interval === 'month' &&
    price.recurring.interval_count === 1 &&
    price.recurring.usage_type === 'licensed'
  );
}

/** Performs read-only account and recurring-price checks. */
export async function testStripeConfig(
  config: Pick<NormalizedConfig, 'environment' | 'organizationId' | 'accessToken' | 'productIds'>
): Promise<TestResult> {
  const account = await getStripe('/v1/account', config.accessToken);
  const accountIssue = validateStripeAccount(account, config.organizationId);
  if (accountIssue) return failedStripeTest([accountIssue]);

  const results = await Promise.all(
    PAYMENT_PLAN_KEYS.map(async (key) => ({
      key,
      result: await getStripe(
        `/v1/prices/${encodeURIComponent(config.productIds[key])}`,
        config.accessToken
      ),
    }))
  );
  const issues = results.flatMap(
    ({ key, result }) => validateStripePrice(result, config, key) ?? []
  );
  if (issues.length)
    return {
      success: false,
      message: 'Stripe settings could not be verified.',
      details: { issues },
    };
  return {
    success: true,
    message: 'Stripe settings look correct. Delivery and the customer portal are not tested.',
    details: { issues: [] },
  };
}

function failedStripeTest(issues: string[]): TestResult {
  return { success: false, message: 'Stripe settings could not be verified.', details: { issues } };
}

function validateStripeAccount(
  account: Awaited<ReturnType<typeof getStripe>>,
  organizationId: string
): string | null {
  if (!account.ok)
    return statusIssue(account.status, account.status === 404 ? 'accountId' : 'secretKey');
  const body = account.body;
  if (
    !body ||
    typeof body !== 'object' ||
    (body as { object?: unknown }).object !== 'account' ||
    typeof (body as { id?: unknown }).id !== 'string'
  )
    return statusIssue(null, 'secretKey');
  if ((body as { id: string }).id !== organizationId)
    return issue('accountId', 'Stripe account does not match the configured account ID.');
  return null;
}

function validateStripePrice(
  result: Awaited<ReturnType<typeof getStripe>>,
  config: Pick<NormalizedConfig, 'environment' | 'organizationId' | 'accessToken' | 'productIds'>,
  key: PaymentPlanKey
): string[] | null {
  const field = `priceIds.${key}`;
  if (!result.ok) return [statusIssue(result.status, field)];
  const body = result.body;
  if (
    !body ||
    typeof body !== 'object' ||
    (body as { object?: unknown }).object !== 'price' ||
    typeof (body as { id?: unknown }).id !== 'string'
  )
    return [statusIssue(null, field)];
  if (!validPrice(body, config.productIds[key], config.environment, key))
    return [
      issue(
        field,
        `Stripe ${PAYMENT_PLANS[key].name} price does not match the required monthly USD plan.`
      ),
    ];
  return null;
}

function stripeRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stripeIdentifier(value: unknown, prefix: string): value is string {
  return typeof value === 'string' && value.startsWith(prefix) && value.length > prefix.length;
}

function stripeSafeMillis(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > Math.floor(Number.MAX_SAFE_INTEGER / 1000)
  )
    return null;
  return value * 1000;
}

const STRIPE_SUBSCRIPTION_STATUSES = new Set<StripeRawStatus>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
  'incomplete',
  'incomplete_expired',
  'canceled',
]);

function stripeSubscriptionCustomer(body: Record<string, unknown>): unknown {
  if (typeof body.customer === 'string') return body.customer;
  return stripeRecord(body.customer) ? body.customer.id : null;
}

function stripeSubscriptionItem(body: Record<string, unknown>): Record<string, unknown> | null {
  if (!stripeRecord(body.items) || !Array.isArray(body.items.data)) return null;
  if (body.items.data.length !== 1 || body.items.has_more !== false) return null;
  const item = body.items.data[0];
  return stripeRecord(item) && item.quantity === 1 ? item : null;
}

function validStripePrice(
  price: Record<string, unknown> | null
): price is Record<string, unknown> & { id: string; unit_amount: number } {
  return (
    !!price &&
    stripeIdentifier(price.id, 'price_') &&
    price.currency === 'usd' &&
    (price.unit_amount === 1000 || price.unit_amount === 2500 || price.unit_amount === 5000) &&
    stripeRecord(price.recurring) &&
    price.recurring.interval === 'month' &&
    price.recurring.interval_count === 1
  );
}

function stripePlanEntry(
  ids: Record<string, string> | string[],
  priceId: string
): [string, string] | undefined {
  return Array.isArray(ids) ? undefined : Object.entries(ids).find(([, id]) => id === priceId);
}

function validStripePriceSelection(
  price: Record<string, unknown>,
  expected: { priceIds: Record<PaymentPlanKey, string> | string[]; knownPriceFallback?: string }
): boolean | 'unmapped' {
  const id = price.id as string;
  const ids = Array.isArray(expected.priceIds)
    ? expected.priceIds
    : Object.values(expected.priceIds);
  if (!ids.includes(id) && id !== expected.knownPriceFallback) return 'unmapped';
  const plan = stripePlanEntry(expected.priceIds, id);
  return !plan || price.unit_amount === PAYMENT_PLANS[plan[0] as PaymentPlanKey].amountCents;
}

function stripeSubscriptionDates(
  body: Record<string, unknown>,
  item: Record<string, unknown>
): { createdAt: number; currentPeriodEnd: number; endedAt: number | null } | null {
  const createdAt = stripeSafeMillis(body.created);
  const currentPeriodEnd = stripeSafeMillis(item.current_period_end);
  const endedAt = body.ended_at == null ? null : stripeSafeMillis(body.ended_at);
  if (createdAt === null || currentPeriodEnd === null) return null;
  if (body.ended_at != null && endedAt === null) return null;
  if (typeof body.cancel_at_period_end !== 'boolean') return null;
  return { createdAt, currentPeriodEnd, endedAt };
}

/** Decode the fixed catalog shape for reconciliation. */
// fallow-ignore-next-line complexity
// fallow-ignore-next-line unused-export
export function decodeStripeSubscription(
  body: unknown,
  expected: {
    subscriptionId: string;
    customerId: string;
    environment: 'sandbox' | 'production';
    priceIds: Record<PaymentPlanKey, string> | string[];
    knownPriceFallback?: string;
  }
): StripeSnapshot | { kind: 'unmapped' } | null {
  if (!stripeRecord(body) || !validStripeSubscriptionHeader(body, expected)) return null;
  const customer = stripeSubscriptionCustomer(body);
  if (customer !== expected.customerId) return null;
  const item = stripeSubscriptionItem(body);
  if (!item) return null;
  return decodeStripeSubscriptionDetails(body, expected, customer as string, item);
}

function decodeStripeSubscriptionDetails(
  body: Record<string, unknown>,
  expected: {
    priceIds: Record<PaymentPlanKey, string> | string[];
    knownPriceFallback?: string;
  },
  customer: string,
  item: Record<string, unknown>
): StripeSnapshot | { kind: 'unmapped' } | null {
  const price = stripeRecord(item.price) ? item.price : null;
  if (!validStripePrice(price)) return null;
  const selection = validStripePriceSelection(price, expected);
  if (selection === 'unmapped') return { kind: 'unmapped' };
  if (!selection || !validSubscriptionStatus(body.status)) return null;
  const dates = stripeSubscriptionDates(body, item);
  if (!dates) return null;
  const metadataUserId = stripeMetadataUserId(body.metadata);
  if (metadataUserId === undefined) return null;
  return {
    subscriptionId: body.id as string,
    customerId: customer,
    productId: price.id,
    metadataUserId,
    rawStatus: body.status as StripeRawStatus,
    ...dates,
    cancelAtPeriodEnd: body.cancel_at_period_end as boolean,
  };
}

function stripeMetadataUserId(value: unknown): string | null | undefined {
  if (!stripeRecord(value) || value.userId === undefined) return null;
  return typeof value.userId === 'string' ? value.userId : undefined;
}

function validSubscriptionStatus(value: unknown): value is StripeRawStatus {
  return typeof value === 'string' && STRIPE_SUBSCRIPTION_STATUSES.has(value as StripeRawStatus);
}

function validStripeSubscriptionHeader(
  body: Record<string, unknown>,
  expected: { subscriptionId: string; environment: 'sandbox' | 'production' }
): boolean {
  return (
    body.object === 'subscription' &&
    body.id === expected.subscriptionId &&
    body.livemode === (expected.environment === 'production')
  );
}
