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
  getReadyProviderConfig,
  requirePaymentsSetupEnabled,
  scope,
} from '../modules/payments/config';
import type {
  polarStatus,
  ActivePaymentsConfig,
  subscriptionStatus,
} from '../modules/payments/config';
import {
  readPolarWebhook,
  subscriptionEvent,
  type PolarSubscriptionEvent,
  type UnmatchedReason,
} from '../modules/payments/polarWebhook';
import {
  changedFields,
  findCustomerRow,
  findNewestCursor,
  findReceipt,
  findSubscription,
  projectStatus,
  retainPlan,
} from '../modules/payments/reconcile';

type ProviderStatus = Infer<typeof polarStatus>;
export type VerificationConfig = {
  configId: Id<'payment_providerConfigs'>;
  revision: number;
  webhookSecret: string;
};
export type ReconciliationResult =
  'applied' | 'duplicate' | 'stale' | 'unmatched' | 'config_changed';
type SubscriptionEvent = PolarSubscriptionEvent;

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
    requirePaymentsSetupEnabled();
    return await getReadyProviderConfig(ctx, 'polar');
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
      requirePaymentsSetupEnabled();
      const config = await getReadyProviderConfig(ctx, 'polar');
      if (!config) return null;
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

function bodyless(code: number): Response {
  return new Response(null, { status: code });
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

/** Ordering tuple: revision, event time, terminal rank, and webhook ID. */
type Tuple = [number, number, number, string];

/** Compares two ordering tuples. Negative when `a` is older than `b`. */
// fallow-ignore-next-line complexity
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

    const planKey = retainPlan(config, row, event.productId);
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

  const parsed = await readPolarWebhook(request, verification);
  if (parsed.kind === 'reject') return bodyless(parsed.status);
  if (parsed.kind === 'ignore') {
    if (parsed.reason) logUnmatched(parsed.reason as UnmatchedReason);
    return bodyless(202);
  }

  let result: { outcome: ReconciliationResult; reason?: UnmatchedReason };
  try {
    result = await ctx.runMutation(internal.polarWebhook.applySubscriptionEvent, {
      configId: verification.configId,
      revision: verification.revision,
      event: parsed.notice,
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
