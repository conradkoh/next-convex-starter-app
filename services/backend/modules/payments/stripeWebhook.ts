import { v } from 'convex/values';

import { STRIPE_VERSION } from './stripe';
import {
  concatBytes,
  hexToBytes,
  readBoundedBody,
  verifyHmacSha256,
  type WebhookRead,
} from './webhookBody';
// fallow-ignore-next-line unused-export
export const STRIPE_BODY_LIMIT = 256 * 1024;
// fallow-ignore-next-line unused-export
export const STRIPE_HEADER_LIMIT = 4096;
// fallow-ignore-next-line unused-export
export const STRIPE_TOLERANCE_SECONDS = 300;
const SUPPORTED = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'checkout.session.completed',
]);

export type StripeNotice = {
  webhookId: string;
  type:
    | 'customer.subscription.created'
    | 'customer.subscription.updated'
    | 'customer.subscription.deleted'
    | 'checkout.session.completed';
  createdSeconds: number;
  subscriptionId: string;
  customerId: string;
  hint?: { sessionId: string; metadataUserId?: string; clientReferenceId?: string };
};

export const stripeNotice = v.object({
  webhookId: v.string(),
  type: v.union(
    v.literal('customer.subscription.created'),
    v.literal('customer.subscription.updated'),
    v.literal('customer.subscription.deleted'),
    v.literal('checkout.session.completed')
  ),
  createdSeconds: v.number(),
  subscriptionId: v.string(),
  customerId: v.string(),
  hint: v.optional(
    v.object({
      sessionId: v.string(),
      metadataUserId: v.optional(v.string()),
      clientReferenceId: v.optional(v.string()),
    })
  ),
});

export type StripeRawStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'unpaid'
  | 'paused'
  | 'incomplete'
  | 'incomplete_expired'
  | 'canceled';
export type StripeSnapshot = {
  subscriptionId: string;
  customerId: string;
  productId: string;
  metadataUserId: string | null;
  rawStatus: StripeRawStatus;
  createdAt: number;
  currentPeriodEnd: number;
  endedAt: number | null;
  cancelAtPeriodEnd: boolean;
};
export const stripeSnapshot = v.object({
  subscriptionId: v.string(),
  customerId: v.string(),
  productId: v.string(),
  metadataUserId: v.union(v.string(), v.null()),
  rawStatus: v.union(
    v.literal('active'),
    v.literal('trialing'),
    v.literal('past_due'),
    v.literal('unpaid'),
    v.literal('paused'),
    v.literal('incomplete'),
    v.literal('incomplete_expired'),
    v.literal('canceled')
  ),
  createdAt: v.number(),
  currentPeriodEnd: v.number(),
  endedAt: v.union(v.number(), v.null()),
  cancelAtPeriodEnd: v.boolean(),
});

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown, prefix: string): value is string {
  return typeof value === 'string' && value.startsWith(prefix) && value.length > prefix.length;
}
function bytes(value: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(value) as Uint8Array<ArrayBuffer>;
}

/** Verify the exact signed bytes before decoding the JSON envelope. */
// fallow-ignore-next-line complexity
export async function readStripeWebhook(
  request: Request,
  key: { webhookSecret: string; environment: 'sandbox' | 'production'; organizationId: string }
): Promise<WebhookRead<StripeNotice>> {
  const header = request.headers.get('stripe-signature');
  if (!header || new TextEncoder().encode(header).byteLength > STRIPE_HEADER_LIMIT)
    return { kind: 'reject', status: 400 };
  const fields = header.split(',');
  const timestamps = fields.filter((part) => part.startsWith('t=')).map((part) => part.slice(2));
  const signatures = fields
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3))
    .filter((s) => /^[0-9a-fA-F]{64}$/.test(s));
  if (
    timestamps.length !== 1 ||
    !/^\d+$/.test(timestamps[0]) ||
    !Number.isSafeInteger(Number(timestamps[0])) ||
    signatures.length === 0
  )
    return { kind: 'reject', status: 400 };
  const timestamp = Number(timestamps[0]);
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > STRIPE_TOLERANCE_SECONDS)
    return { kind: 'reject', status: 400 };
  const body = await readBoundedBody(request, STRIPE_BODY_LIMIT);
  if (body === 400 || body === 413) return { kind: 'reject', status: body };
  const signed = concatBytes(bytes(`${timestamps[0]}.`), body);
  let valid: boolean[];
  try {
    valid = await Promise.all(
      signatures.map(async (signature) => {
        const sig = hexToBytes(signature);
        return sig ? verifyHmacSha256(bytes(key.webhookSecret), signed, sig) : false;
      })
    );
  } catch {
    return { kind: 'reject', status: 400 };
  }
  if (!valid.some(Boolean)) return { kind: 'reject', status: 400 };
  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return { kind: 'reject', status: 400 };
  }
  if (!record(envelope) || typeof envelope.type !== 'string')
    return { kind: 'reject', status: 400 };
  if (!SUPPORTED.has(envelope.type)) return { kind: 'ignore' };
  if (
    envelope.account !== undefined &&
    envelope.account !== null &&
    envelope.account !== key.organizationId
  )
    return { kind: 'ignore' };
  if (envelope.context !== undefined && envelope.context !== null) return { kind: 'ignore' };
  if (
    envelope.api_version !== STRIPE_VERSION ||
    typeof envelope.livemode !== 'boolean' ||
    envelope.livemode !== (key.environment === 'production') ||
    !id(envelope.id, 'evt_') ||
    !Number.isSafeInteger(envelope.created) ||
    (envelope.created as number) < 0 ||
    !record(envelope.data) ||
    !record(envelope.data.object)
  )
    return { kind: 'reject', status: 400 };
  const object = envelope.data.object;
  const type = envelope.type as StripeNotice['type'];
  if (type === 'checkout.session.completed' && object.mode !== 'subscription')
    return { kind: 'ignore' };
  if (type === 'checkout.session.completed') {
    if (!id(object.id, 'cs_') || !id(object.subscription, 'sub_') || !id(object.customer, 'cus_'))
      return { kind: 'reject', status: 400 };
    const metadata = record(object.metadata) ? object.metadata : {};
    if (metadata.userId !== undefined && typeof metadata.userId !== 'string')
      return { kind: 'reject', status: 400 };
    if (
      object.client_reference_id !== undefined &&
      object.client_reference_id !== null &&
      typeof object.client_reference_id !== 'string'
    )
      return { kind: 'reject', status: 400 };
    return {
      kind: 'recognized',
      notice: {
        webhookId: envelope.id,
        type,
        createdSeconds: envelope.created as number,
        subscriptionId: object.subscription,
        customerId: object.customer,
        hint: {
          sessionId: object.id,
          ...(typeof metadata.userId === 'string' ? { metadataUserId: metadata.userId } : {}),
          ...(typeof object.client_reference_id === 'string'
            ? { clientReferenceId: object.client_reference_id }
            : {}),
        },
      },
    };
  }
  if (!id(object.id, 'sub_') || !id(object.customer, 'cus_'))
    return { kind: 'reject', status: 400 };
  return {
    kind: 'recognized',
    notice: {
      webhookId: envelope.id,
      type,
      createdSeconds: envelope.created as number,
      subscriptionId: object.id,
      customerId: object.customer,
    },
  };
}

// fallow-ignore-next-line unused-export
export { decodeStripeSubscription } from './stripe';
