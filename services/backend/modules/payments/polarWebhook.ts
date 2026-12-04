/** Polar webhook parser. This module has no generated Convex imports. */
import { v, type Infer } from 'convex/values';

import { decodeWebhookSecret, isVersion4Uuid, polarStatus } from './config';
import { concatBytes, readBoundedBody, verifyHmacSha256 } from './webhookBody';
import type { WebhookRead } from './webhookBody';

/** Polar API version the receiver accepts. Signed payloads and the optional header must agree. */
// fallow-ignore-next-line unused-export
export const API_VERSION = '2026-10';

/** Largest raw body read. Larger deliveries are refused before verification. */
const MAX_BODY_BYTES = 262_144;

/** Largest `webhook-signature` header, in bytes. */
const MAX_SIGNATURE_HEADER_BYTES = 4096;

/** Largest allowed clock difference between the delivery timestamp and the receipt clock. */
const TIMESTAMP_TOLERANCE_SECONDS = 300;

/** Longest text user reference, in characters. */
const MAX_REFERENCE_LENGTH = 200;

/** Subscription events the receiver reconciles. Other event types are acknowledged and ignored. */
// fallow-ignore-next-line unused-export
export const SUPPORTED_EVENT_TYPES: ReadonlySet<string> = new Set([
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
export const subscriptionEvent = v.object({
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

export type PolarSubscriptionEvent = Infer<typeof subscriptionEvent>;
type SubscriptionEvent = PolarSubscriptionEvent;
type ProviderStatus = Infer<typeof polarStatus>;
type SupportedEventType = SubscriptionEvent['type'];

/** Static reasons for an unmatched or malformed delivery. Logs record only these labels. */
export type UnmatchedReason =
  | 'organization_mismatch'
  | 'embedded_mismatch'
  | 'customer_changed'
  | 'unmapped_product'
  | 'user_reference';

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
  return readBoundedBody(request, MAX_BODY_BYTES);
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
  const prefix = new TextEncoder().encode(`${input.webhookId}.${input.timestamp}.`);
  const signed = concatBytes(prefix, input.body);
  for (const candidate of input.signature.split(' ')) {
    const signature = decodeCandidate(candidate);
    if (
      signature &&
      (await verifyHmacSha256(
        keyBytes as Uint8Array<ArrayBuffer>,
        signed as Uint8Array<ArrayBuffer>,
        signature
      ))
    )
      return true;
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

/** Verify and parse one Polar request in the established transport order. */
// fallow-ignore-next-line complexity
export async function readPolarWebhook(
  request: Request,
  key: { webhookSecret: string; organizationId?: string; environment?: 'sandbox' | 'production' }
): Promise<WebhookRead<PolarSubscriptionEvent> & { webhookId?: string }> {
  const headers = readSigningHeaders(request);
  if (!headers || !isFreshTimestamp(headers.timestamp)) return { kind: 'reject', status: 401 };
  const body = await readRawBody(request);
  if (body === 400 || body === 413) return { kind: 'reject', status: body };
  const versionHeader = request.headers.get('webhook-api-version');
  if (!(await verifySignature({ ...headers, body }, key.webhookSecret)))
    return { kind: 'reject', status: 401 };
  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return { kind: 'reject', status: 400 };
  }
  if (!isRecord(envelope) || typeof envelope.type !== 'string' || envelope.type.length === 0)
    return { kind: 'reject', status: 400 };
  if (!SUPPORTED_EVENT_TYPES.has(envelope.type)) return { kind: 'ignore' };
  if (
    envelope.api_version !== API_VERSION ||
    (versionHeader !== null && versionHeader !== API_VERSION)
  )
    return { kind: 'reject', status: 400 };
  const parsed = parseDelivery(envelope, envelope.type as SupportedEventType);
  if (parsed.kind === 'malformed') return { kind: 'reject', status: 400 };
  if (parsed.kind === 'unmatched') return { kind: 'ignore', reason: parsed.reason };
  return {
    kind: 'recognized',
    notice: { ...parsed.event, webhookId: headers.webhookId },
    webhookId: headers.webhookId,
  };
}
