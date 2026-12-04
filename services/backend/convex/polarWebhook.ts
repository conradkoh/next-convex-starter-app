/**
 * Polar subscription webhook and reconciliation.
 *
 * `receive` verifies one signed delivery and parses it. `applySubscriptionEvent` is the only
 * writer of subscription state. It runs one transaction that checks the active configuration,
 * the receipt, ownership, ordering, and the projection, then writes the rows and the receipt.
 * The success redirect is never read here.
 */
import { ConvexError, v, type Infer } from 'convex/values';

import type { PaymentPlanKey } from '../config/paymentPlans';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { httpAction, internalMutation, internalQuery } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import {
  decodeWebhookSecret,
  isVersion4Uuid,
  PAYMENT_PLAN_KEYS,
  polarStatus,
  requirePaymentsConfig,
  scope,
  type ActivePaymentsConfig,
  type subscriptionStatus,
} from '../modules/payments/config';

/** Polar API version the receiver accepts. Signed payloads and the optional header must agree. */
const API_VERSION = '2026-10';

/** Largest raw body read. Larger deliveries are refused before verification. */
const MAX_BODY_BYTES = 262_144;

/** Largest `webhook-signature` header, in bytes. */
const MAX_SIGNATURE_HEADER_BYTES = 4096;

/** Largest allowed clock difference between the delivery timestamp and the receipt clock. */
const TIMESTAMP_TOLERANCE_SECONDS = 300;

/** Longest text user reference, in characters. */
const MAX_REFERENCE_LENGTH = 200;

/** Subscription events the receiver reconciles. Other event types are acknowledged and ignored. */
const SUPPORTED_EVENT_TYPES: ReadonlySet<string> = new Set([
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
]);

/** Raw provider statuses the receiver accepts. Any other status is malformed. */
const RAW_STATUSES: ReadonlySet<string> = new Set([
  'incomplete',
  'incomplete_expired',
  'trialing',
  'active',
  'past_due',
  'canceled',
  'unpaid',
  'paused',
  'trial_ended',
]);

const supportedSubscriptionEvent = v.union(
  v.literal('subscription.created'),
  v.literal('subscription.active'),
  v.literal('subscription.updated'),
  v.literal('subscription.canceled'),
  v.literal('subscription.uncanceled'),
  v.literal('subscription.cycled'),
  v.literal('subscription.revoked'),
  v.literal('subscription.past_due'),
  v.literal('subscription.paused'),
  v.literal('subscription.resumed'),
  v.literal('subscription.migrated')
);

/** One reconciled provider snapshot. Microsecond fields order snapshots. Millisecond fields are display dates. */
const subscriptionEvent = v.object({
  type: supportedSubscriptionEvent,
  webhookId: v.string(),
  providerRevisionUs: v.number(),
  eventUs: v.number(),
  organizationId: v.string(),
  subscriptionId: v.string(),
  productId: v.string(),
  customerId: v.string(),
  externalUserId: v.union(v.string(), v.null()),
  metadataUserId: v.union(v.string(), v.null()),
  providerStatus: polarStatus,
  createdAt: v.number(),
  currentPeriodEnd: v.number(),
  endedAt: v.union(v.number(), v.null()),
  cancelAtPeriodEnd: v.boolean(),
});

type SubscriptionEvent = Infer<typeof subscriptionEvent>;
type ProviderStatus = Infer<typeof polarStatus>;
type SupportedEventType = SubscriptionEvent['type'];

/** Configuration snapshot that the receiver verifies against. */
export type VerificationConfig = {
  configId: Id<'payment_providerConfigs'>;
  revision: number;
  webhookSecret: string;
};

/** Outcome of one reconciliation transaction. */
export type ReconciliationResult =
  'applied' | 'duplicate' | 'stale' | 'unmatched' | 'config_changed';

/** Static reasons for an unmatched or malformed delivery. Logs record only these labels. */
type UnmatchedReason =
  | 'organization_mismatch'
  | 'embedded_mismatch'
  | 'customer_changed'
  | 'unmapped_product'
  | 'user_reference';

// ─── Verification configuration ─────────────────────────────────────────────

/** True when the error is the typed `FEATURE_DISABLED` raised by the configuration guard. */
function isFeatureDisabled(error: unknown): boolean {
  return (
    error instanceof ConvexError && (error.data as { code?: unknown })?.code === 'FEATURE_DISABLED'
  );
}

/** Returns the active configuration, or null when the guard reports it unavailable. */
async function readActiveConfig(ctx: MutationCtx): Promise<ActivePaymentsConfig | null> {
  try {
    return await requirePaymentsConfig(ctx);
  } catch (error) {
    if (isFeatureDisabled(error)) return null;
    throw error;
  }
}

/** Returns the verification snapshot, or null when payments are unavailable. */
export const getVerificationConfig = internalQuery({
  args: {},
  handler: async (ctx): Promise<VerificationConfig | null> => {
    try {
      const config = await requirePaymentsConfig(ctx);
      return {
        configId: config._id,
        revision: config.revision,
        webhookSecret: config.webhookSecret,
      };
    } catch (error) {
      if (isFeatureDisabled(error)) return null;
      throw error;
    }
  },
});

// ─── Transport ──────────────────────────────────────────────────────────────

/** Returns a bodyless response with the given status. Transport responses carry no provider data. */
function bodyless(code: number): Response {
  return new Response(null, { status: code });
}

const WEBHOOK_ID = /^[\x21-\x7e]{1,200}$/;
const DECIMAL_SECONDS = /^\d+$/;

/** Checks the signing headers that are not part of the signature itself. */
// fallow-ignore-next-line complexity
function readSigningHeaders(request: Request): {
  webhookId: string;
  timestamp: string;
  signature: string;
} | null {
  const webhookId = request.headers.get('webhook-id');
  const timestamp = request.headers.get('webhook-timestamp');
  const signature = request.headers.get('webhook-signature');
  if (!webhookId || !WEBHOOK_ID.test(webhookId)) return null;
  if (!timestamp || !DECIMAL_SECONDS.test(timestamp)) return null;
  if (!Number.isSafeInteger(Number(timestamp))) return null;
  if (!signature || new TextEncoder().encode(signature).byteLength > MAX_SIGNATURE_HEADER_BYTES) {
    return null;
  }
  return { webhookId, timestamp, signature };
}

/** True when the delivery timestamp lies within the tolerance of the receipt clock. */
function isFreshTimestamp(timestamp: string): boolean {
  const receivedSeconds = Math.floor(Date.now() / 1000);
  return Math.abs(receivedSeconds - Number(timestamp)) <= TIMESTAMP_TOLERANCE_SECONDS;
}

/**
 * Reads the raw body through a stream. Returns 413 above the limit and 400 on a stream failure.
 * The reader is cancelled as soon as the limit is exceeded.
 */
// fallow-ignore-next-line complexity
async function readRawBody(request: Request): Promise<Uint8Array | 400 | 413> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return 413;
      }
      chunks.push(value);
    }
  } catch {
    return 400;
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Decodes one `v1,<base64>` candidate into 32 signature bytes. Other candidates return null. */
// fallow-ignore-next-line complexity
function decodeCandidate(candidate: string): Uint8Array<ArrayBuffer> | null {
  if (!candidate.startsWith('v1,')) return null;
  const encoded = candidate.slice(3);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  if (binary.length !== 32) return null;
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Verifies Standard Webhooks HMAC-SHA256 over the exact header prefix and body bytes.
 * Accepts when any space-separated `v1` candidate verifies. Other versions are ignored.
 */
// fallow-ignore-next-line complexity
async function verifySignature(
  input: { webhookId: string; timestamp: string; signature: string; body: Uint8Array },
  webhookSecret: string
): Promise<boolean> {
  const keyBytes = decodeWebhookSecret(webhookSecret);
  if (!keyBytes) return false;
  const prefix = new Uint8Array(new TextEncoder().encode(`${input.webhookId}.${input.timestamp}.`));
  const signed = new Uint8Array(prefix.length + input.body.length);
  signed.set(prefix);
  signed.set(input.body, prefix.length);
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  for (const candidate of input.signature.split(' ')) {
    const bytes = decodeCandidate(candidate);
    if (bytes && (await crypto.subtle.verify('HMAC', key, bytes, signed))) return true;
  }
  return false;
}

// ─── Provider snapshot parsing ──────────────────────────────────────────────

/**
 * ISO date-time with a zone designator and zero to six fractional digits. The zone is `Z`
 * or `±HH:MM`. Dates without a zone are rejected.
 */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses a provider date-time into epoch microseconds and epoch milliseconds.
 * The calendar date is validated before the offset is applied. Returns null when invalid.
 */
// fallow-ignore-next-line complexity
function parseProviderTime(raw: unknown): { us: number; ms: number } | null {
  if (typeof raw !== 'string') return null;
  const match = ISO_DATE_TIME.exec(raw);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction = '', zone] = match;
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    calendar.getUTCFullYear() !== Number(year) ||
    calendar.getUTCMonth() !== Number(month) - 1 ||
    calendar.getUTCDate() !== Number(day)
  ) {
    return null;
  }
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const wholeMs = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`);
  if (!Number.isFinite(wholeMs)) return null;
  const micro = Number(fraction.padEnd(6, '0'));
  const us = wholeMs * 1000 + micro;
  if (!Number.isSafeInteger(us)) return null;
  return { us, ms: Math.floor(us / 1000) };
}

/** A user reference: absent, a text value, or malformed. Malformed references are never resolved. */
type Reference = { kind: 'absent' } | { kind: 'value'; value: string } | { kind: 'malformed' };

const ABSENT: Reference = { kind: 'absent' };
const MALFORMED_REFERENCE: Reference = { kind: 'malformed' };

function textReference(raw: unknown): Reference {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REFERENCE_LENGTH) {
    return MALFORMED_REFERENCE;
  }
  return { kind: 'value', value: raw };
}

/** Customer external ID. Absent and null both mean absent. */
function externalReference(raw: unknown): Reference {
  return raw === undefined || raw === null ? ABSENT : textReference(raw);
}

/** Metadata user ID. Only an omitted key means absent. A null value is malformed. */
function metadataReference(raw: unknown): Reference {
  return raw === undefined ? ABSENT : textReference(raw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProviderStatus(value: unknown): value is ProviderStatus {
  return typeof value === 'string' && RAW_STATUSES.has(value);
}

/** Result of parsing one supported delivery. */
type ParsedDelivery =
  | { kind: 'event'; event: Omit<SubscriptionEvent, 'webhookId'> }
  | { kind: 'unmatched'; reason: UnmatchedReason }
  | { kind: 'malformed' };

const MALFORMED: ParsedDelivery = { kind: 'malformed' };

/**
 * Parses one supported delivery. Structural problems are malformed. Well-formed references
 * that cannot be trusted, and conflicting embedded IDs, are unmatched.
 */
// fallow-ignore-next-line complexity
function parseDelivery(
  envelope: Record<string, unknown>,
  type: SupportedEventType
): ParsedDelivery {
  const eventTime = parseProviderTime(envelope.timestamp);
  const data = envelope.data;
  if (!eventTime || !isRecord(data)) return MALFORMED;
  const customer = data.customer;
  const product = data.product;
  if (!isRecord(customer) || !isRecord(product)) return MALFORMED;
  const metadata = isRecord(data.metadata) ? data.metadata : {};

  if (
    !isVersion4Uuid(data.id) ||
    !isVersion4Uuid(data.product_id) ||
    !isVersion4Uuid(data.customer_id) ||
    !isVersion4Uuid(product.id) ||
    !isVersion4Uuid(product.organization_id) ||
    !isVersion4Uuid(customer.id) ||
    !isVersion4Uuid(customer.organization_id)
  ) {
    return MALFORMED;
  }
  if (!isProviderStatus(data.status)) return MALFORMED;
  if (typeof data.cancel_at_period_end !== 'boolean') return MALFORMED;

  const createdAt = parseProviderTime(data.created_at);
  const periodEnd = parseProviderTime(data.current_period_end);
  const revision = parseProviderTime(data.modified_at ?? data.created_at);
  const endedAt =
    data.ended_at === undefined || data.ended_at === null ? null : parseProviderTime(data.ended_at);
  if (!createdAt || !periodEnd || !revision) return MALFORMED;
  if (data.ended_at !== undefined && data.ended_at !== null && !endedAt) return MALFORMED;

  if (product.id !== data.product_id || customer.id !== data.customer_id) {
    return { kind: 'unmatched', reason: 'embedded_mismatch' };
  }
  if (customer.organization_id !== product.organization_id) {
    return { kind: 'unmatched', reason: 'organization_mismatch' };
  }

  const external = externalReference(customer.external_id);
  const metadataRef = metadataReference(metadata.userId);
  if (external.kind === 'malformed' || metadataRef.kind === 'malformed') {
    return { kind: 'unmatched', reason: 'user_reference' };
  }

  return {
    kind: 'event',
    event: {
      type,
      providerRevisionUs: revision.us,
      eventUs: eventTime.us,
      organizationId: product.organization_id,
      subscriptionId: data.id,
      productId: data.product_id,
      customerId: data.customer_id,
      externalUserId: external.kind === 'value' ? external.value : null,
      metadataUserId: metadataRef.kind === 'value' ? metadataRef.value : null,
      providerStatus: data.status,
      createdAt: createdAt.ms,
      currentPeriodEnd: periodEnd.ms,
      endedAt: endedAt?.ms ?? null,
      cancelAtPeriodEnd: data.cancel_at_period_end,
    },
  };
}

// ─── Projection ─────────────────────────────────────────────────────────────

/** Materially compared subscription fields. Owner and customer are immutable and not listed. */
type Projection = {
  productId: string;
  planKey: PaymentPlanKey;
  providerStatus: ProviderStatus;
  status: Infer<typeof subscriptionStatus>;
  currentPeriodEnd: number;
  endedAt: number | null;
  cancelAtPeriodEnd: boolean;
  revoked: boolean;
  priority: number;
};

/**
 * Maps a provider status to the normalized status and priority. A terminal snapshot
 * (revocation, or canceled with an end date) is always expired at priority zero.
 */
// fallow-ignore-next-line complexity
function projectStatus(
  providerStatus: ProviderStatus,
  terminal: boolean
): { status: Infer<typeof subscriptionStatus>; priority: number } {
  if (terminal) return { status: 'expired', priority: 0 };
  switch (providerStatus) {
    case 'active':
    case 'trialing':
      return { status: providerStatus, priority: 3 };
    case 'past_due':
    case 'unpaid':
      return { status: 'past_due', priority: 2 };
    case 'paused':
      return { status: 'incomplete', priority: 2 };
    case 'incomplete':
      return { status: 'incomplete', priority: 1 };
    case 'canceled':
      return { status: 'canceled', priority: 0 };
    case 'incomplete_expired':
    case 'trial_ended':
      return { status: 'expired', priority: 0 };
  }
}

/** Returns the plan key for a product ID, or null when no catalog plan uses it. */
function planForProduct(
  productIds: Record<PaymentPlanKey, string>,
  productId: string
): PaymentPlanKey | null {
  return PAYMENT_PLAN_KEYS.find((key) => productIds[key] === productId) ?? null;
}

/** Returns only the fields whose values differ. An empty object means a fresh no-op. */
function changedFields(current: Projection, next: Projection): Partial<Projection> {
  const changes: Partial<Projection> = {};
  for (const key of Object.keys(next) as (keyof Projection)[]) {
    if (current[key] !== next[key]) {
      (changes as Record<string, unknown>)[key] = next[key];
    }
  }
  return changes;
}

/** Ordering tuple: revision, event time, terminal rank, and webhook ID. */
type Tuple = [number, number, number, string];

/** Compares two ordering tuples. Negative when `a` is older than `b`. */
function compareTuples(a: Tuple, b: Tuple): number {
  const numeric = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (numeric !== 0) return numeric;
  if (a[3] < b[3]) return -1;
  return a[3] > b[3] ? 1 : 0;
}

// ─── Reconciliation ─────────────────────────────────────────────────────────

/**
 * Resolves the owner. Both references must agree when both are present. Two absent
 * references use only the known owner of the same customer. Returns null when unresolved.
 */
// fallow-ignore-next-line complexity
function resolveOwnerId(
  ctx: MutationCtx,
  event: SubscriptionEvent,
  row: Doc<'payment_subscriptions'> | null
): Id<'users'> | null {
  const references = [event.externalUserId, event.metadataUserId].filter(
    (value): value is string => value !== null
  );
  if (references.length === 0) {
    return row && row.customerId === event.customerId ? row.userId : null;
  }
  const ids = references.map((value) => ctx.db.normalizeId('users', value));
  const first = ids[0];
  if (!first || ids.some((id) => id !== first)) return null;
  return first;
}

/** Records a static anomaly label. Carries no identifiers. */
function logAnomaly(message: string): void {
  console.warn(`Polar subscription webhook: ${message}`);
}

type PaymentScope = ReturnType<typeof scope>;

/** Returns the receipt for one delivery in the scope, or null. */
function findReceipt(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  webhookId: string
): Promise<Doc<'payment_webhookEvents'> | null> {
  return ctx.db
    .query('payment_webhookEvents')
    .withIndex('by_scope_webhook', (q) =>
      q
        .eq('provider', paymentScope.provider)
        .eq('environment', paymentScope.environment)
        .eq('organizationId', paymentScope.organizationId)
        .eq('webhookId', webhookId)
    )
    .unique();
}

/** Returns the stored row for one provider subscription in the scope, or null. */
function findSubscription(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  subscriptionId: string
): Promise<Doc<'payment_subscriptions'> | null> {
  return ctx.db
    .query('payment_subscriptions')
    .withIndex('by_scope_subscription', (q) =>
      q
        .eq('provider', paymentScope.provider)
        .eq('environment', paymentScope.environment)
        .eq('organizationId', paymentScope.organizationId)
        .eq('subscriptionId', subscriptionId)
    )
    .unique();
}

/** Returns the stored row that already owns this customer in the scope, or null. */
function findCustomerRow(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  customerId: string
): Promise<Doc<'payment_subscriptions'> | null> {
  return ctx.db
    .query('payment_subscriptions')
    .withIndex('by_scope_customer', (q) =>
      q
        .eq('provider', paymentScope.provider)
        .eq('environment', paymentScope.environment)
        .eq('organizationId', paymentScope.organizationId)
        .eq('customerId', customerId)
    )
    .first();
}

/** Returns the newest accepted receipt that carries a cursor for this subscription, or null. */
function findNewestCursor(
  ctx: MutationCtx,
  subscriptionDocId: Id<'payment_subscriptions'>
): Promise<Doc<'payment_webhookEvents'> | null> {
  return ctx.db
    .query('payment_webhookEvents')
    .withIndex('by_subscription_cursor', (q) => q.eq('cursor.subscription', subscriptionDocId))
    .order('desc')
    .first();
}

/**
 * Returns the plan key for this event. A known row keeps its plan while its product is
 * unchanged. Otherwise the signed product must match one configured plan.
 */
function planKeyFor(
  config: ActivePaymentsConfig,
  row: Doc<'payment_subscriptions'> | null,
  productId: string
): PaymentPlanKey | null {
  if (row && row.productId === productId) return row.planKey;
  return planForProduct(config.productIds, productId);
}

/**
 * Returns the owner for this event, or null when the owner cannot be trusted. Checks the
 * user type, the existing owner, and the customer's owner in the scope.
 */
// fallow-ignore-next-line complexity
async function ownerFor(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  event: SubscriptionEvent,
  row: Doc<'payment_subscriptions'> | null
): Promise<Id<'users'> | null> {
  const userId = resolveOwnerId(ctx, event, row);
  if (!userId) return null;
  if (row && row.userId !== userId) return null;
  const user = await ctx.db.get('users', userId);
  if (!user || user.type !== 'full') return null;
  const customerRow = await findCustomerRow(ctx, paymentScope, event.customerId);
  if (customerRow && customerRow.userId !== userId) return null;
  return userId;
}

/** Returns 1 for explicit revocation or a canceled snapshot with an end date. Otherwise 0. */
function terminalRankOf(event: SubscriptionEvent): number {
  const revoked = event.type === 'subscription.revoked';
  const endedCancellation = event.providerStatus === 'canceled' && event.endedAt !== null;
  return revoked || endedCancellation ? 1 : 0;
}

/**
 * Returns true when this snapshot must not change the row. A snapshot older than the newest
 * accepted cursor is stale. So is any nonterminal snapshot after a revocation.
 */
function isStale(
  newest: Doc<'payment_webhookEvents'>,
  event: SubscriptionEvent,
  terminalRank: number
): boolean {
  const cursor = newest.cursor;
  if (!cursor) return false;
  if (cursor.terminalRank === 1 && terminalRank === 0) {
    logAnomaly('nonterminal snapshot after revocation was ignored.');
    return true;
  }
  const incoming: Tuple = [event.providerRevisionUs, event.eventUs, terminalRank, event.webhookId];
  const newestTuple: Tuple = [
    cursor.providerRevisionUs,
    cursor.eventUs,
    cursor.terminalRank,
    newest.webhookId,
  ];
  return compareTuples(incoming, newestTuple) < 0;
}

/** Writes the projection. Inserts a new row or patches only the fields that changed. */
async function writeProjection(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  row: Doc<'payment_subscriptions'> | null,
  event: SubscriptionEvent,
  ownership: { userId: Id<'users'>; planKey: PaymentPlanKey; terminalRank: number }
): Promise<Id<'payment_subscriptions'>> {
  const { status, priority } = projectStatus(event.providerStatus, ownership.terminalRank === 1);
  const next: Projection = {
    productId: event.productId,
    planKey: ownership.planKey,
    providerStatus: event.providerStatus,
    status,
    currentPeriodEnd: event.currentPeriodEnd,
    endedAt: event.endedAt,
    cancelAtPeriodEnd: event.cancelAtPeriodEnd,
    revoked: ownership.terminalRank === 1,
    priority,
  };
  const now = Date.now();
  if (!row) {
    return ctx.db.insert('payment_subscriptions', {
      ...paymentScope,
      userId: ownership.userId,
      subscriptionId: event.subscriptionId,
      customerId: event.customerId,
      createdAt: event.createdAt,
      updatedAt: now,
      ...next,
    });
  }
  const changes = changedFields(row, next);
  if (Object.keys(changes).length > 0) {
    await ctx.db.patch('payment_subscriptions', row._id, { ...changes, updatedAt: now });
  }
  return row._id;
}

/**
 * Applies one verified snapshot in a single transaction. The configuration check comes
 * first, then the receipt, ownership, ordering, and projection.
 */
export const applySubscriptionEvent = internalMutation({
  args: {
    configId: v.id('payment_providerConfigs'),
    revision: v.number(),
    event: subscriptionEvent,
  },
  // fallow-ignore-next-line complexity
  handler: async (
    ctx,
    args
  ): Promise<{ outcome: ReconciliationResult; reason?: UnmatchedReason }> => {
    const config = await readActiveConfig(ctx);
    if (!config || config._id !== args.configId || config.revision !== args.revision) {
      return { outcome: 'config_changed' };
    }
    const { event } = args;
    const paymentScope = scope(config);

    if (await findReceipt(ctx, paymentScope, event.webhookId)) return { outcome: 'duplicate' };
    if (event.organizationId !== config.organizationId) {
      return { outcome: 'unmatched', reason: 'organization_mismatch' };
    }

    const row = await findSubscription(ctx, paymentScope, event.subscriptionId);
    if (row && row.customerId !== event.customerId) {
      return { outcome: 'unmatched', reason: 'customer_changed' };
    }

    const planKey = planKeyFor(config, row, event.productId);
    if (!planKey) return { outcome: 'unmatched', reason: 'unmapped_product' };

    const userId = await ownerFor(ctx, paymentScope, event, row);
    if (!userId) return { outcome: 'unmatched', reason: 'user_reference' };

    const terminalRank = terminalRankOf(event);
    const newest = row ? await findNewestCursor(ctx, row._id) : null;
    if (newest && isStale(newest, event, terminalRank)) {
      await ctx.db.insert('payment_webhookEvents', {
        ...paymentScope,
        webhookId: event.webhookId,
        outcome: 'stale',
      });
      return { outcome: 'stale' };
    }

    const subscriptionDocId = await writeProjection(ctx, paymentScope, row, event, {
      userId,
      planKey,
      terminalRank,
    });
    await ctx.db.insert('payment_webhookEvents', {
      ...paymentScope,
      webhookId: event.webhookId,
      outcome: 'accepted',
      cursor: {
        subscription: subscriptionDocId,
        providerRevisionUs: event.providerRevisionUs,
        eventUs: event.eventUs,
        terminalRank,
      },
    });
    return { outcome: 'applied' };
  },
});

// ─── HTTP action ────────────────────────────────────────────────────────────

/** Logs a static unmatched label. The delivery's identifiers and data stay out of logs. */
function logUnmatched(reason: UnmatchedReason): void {
  console.warn(`Polar subscription webhook: unmatched delivery (${reason}).`);
}

/**
 * Verifies, parses, and reconciles one Polar webhook delivery. Returns only a bodyless status.
 * 404 when payments are unavailable, 401 for signing failures, 400 for malformed data,
 * 413 for oversized bodies, 202 for unmatched data, 204 for a reconciled delivery,
 * and 503 when the configuration changed or the transaction failed.
 */
// fallow-ignore-next-line complexity
export const receive = httpAction(async (ctx, request): Promise<Response> => {
  let verification: VerificationConfig | null;
  try {
    verification = await ctx.runQuery(internal.polarWebhook.getVerificationConfig, {});
  } catch {
    return bodyless(503);
  }
  if (!verification) return bodyless(404);

  const headers = readSigningHeaders(request);
  if (!headers || !isFreshTimestamp(headers.timestamp)) return bodyless(401);

  const body = await readRawBody(request);
  if (body === 400 || body === 413) return bodyless(body);

  const apiVersionHeader = request.headers.get('webhook-api-version');
  if (!(await verifySignature({ ...headers, body }, verification.webhookSecret)))
    return bodyless(401);

  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return bodyless(400);
  }
  if (!isRecord(envelope) || typeof envelope.type !== 'string' || envelope.type.length === 0) {
    return bodyless(400);
  }
  if (!SUPPORTED_EVENT_TYPES.has(envelope.type)) return bodyless(202);

  if (envelope.api_version !== API_VERSION) return bodyless(400);
  if (apiVersionHeader !== null && apiVersionHeader !== API_VERSION) return bodyless(400);

  const parsed = parseDelivery(envelope, envelope.type as SupportedEventType);
  if (parsed.kind === 'malformed') return bodyless(400);
  if (parsed.kind === 'unmatched') {
    logUnmatched(parsed.reason);
    return bodyless(202);
  }

  let result: { outcome: ReconciliationResult; reason?: UnmatchedReason };
  try {
    result = await ctx.runMutation(internal.polarWebhook.applySubscriptionEvent, {
      configId: verification.configId,
      revision: verification.revision,
      event: { ...parsed.event, webhookId: headers.webhookId },
    });
  } catch {
    return bodyless(503);
  }
  switch (result.outcome) {
    case 'applied':
    case 'duplicate':
    case 'stale':
      return bodyless(204);
    case 'unmatched':
      logUnmatched(result.reason ?? 'user_reference');
      return bodyless(202);
    case 'config_changed':
      return bodyless(503);
  }
});
