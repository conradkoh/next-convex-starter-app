import { settleCompletedCheckout } from './checkoutAttempts';
import { PAYMENT_PLAN_KEYS, scope, type ActivePaymentsConfig, type PaymentScope } from './config';
import type { StripeNotice, StripeSnapshot } from './stripeWebhook';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';

export type CanonicalSnapshot = {
  subscriptionId: string;
  customerId: string;
  productId: string;
  externalUserId: string | null;
  metadataUserId: string | null;
  rawStatus: Doc<'payment_subscriptions'>['providerStatus'];
  createdAt: number;
  currentPeriodEnd: number;
  endedAt: number | null;
  cancelAtPeriodEnd: boolean;
};

export function findReceipt(
  ctx: MutationCtx | QueryCtx,
  paymentScope: PaymentScope,
  webhookId: string
) {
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
export function findSubscription(
  ctx: MutationCtx | QueryCtx,
  paymentScope: PaymentScope,
  subscriptionId: string
) {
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
export function findCustomerRow(
  ctx: MutationCtx | QueryCtx,
  paymentScope: PaymentScope,
  customerId: string
) {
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
export function findNewestCursor(
  ctx: MutationCtx | QueryCtx,
  subscriptionDocId: Id<'payment_subscriptions'>
) {
  return ctx.db
    .query('payment_webhookEvents')
    .withIndex('by_subscription_cursor', (q) => q.eq('cursor.subscription', subscriptionDocId))
    .order('desc')
    .first();
}

/** Resolve an existing full user from metadata or retain the same subscription's owner. */
// fallow-ignore-next-line complexity
async function resolveOwner(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  snapshot: CanonicalSnapshot,
  row: Doc<'payment_subscriptions'> | null
): Promise<Id<'users'> | null> {
  const raw = snapshot.metadataUserId ?? snapshot.externalUserId;
  const userId =
    raw === null
      ? row && row.customerId === snapshot.customerId
        ? row.userId
        : null
      : ctx.db.normalizeId('users', raw);
  if (!userId || (row && row.userId !== userId)) return null;
  const user = await ctx.db.get('users', userId);
  if (!user || user.type !== 'full') return null;
  const customer = await findCustomerRow(ctx, paymentScope, snapshot.customerId);
  return customer && customer.userId !== userId ? null : userId;
}

export function retainPlan(
  config: ActivePaymentsConfig,
  row: Doc<'payment_subscriptions'> | null,
  productId: string
) {
  if (row?.productId === productId) return row.planKey;
  return PAYMENT_PLAN_KEYS.find((key) => config.productIds[key] === productId) ?? null;
}

// fallow-ignore-next-line complexity
export function projectStatus(
  raw: Doc<'payment_subscriptions'>['providerStatus'],
  terminal: boolean
) {
  if (terminal) return { status: 'expired' as const, priority: 0 };
  switch (raw) {
    case 'active':
    case 'trialing':
      return { status: raw, priority: 3 };
    case 'past_due':
    case 'unpaid':
      return { status: 'past_due' as const, priority: 2 };
    case 'paused':
      return { status: 'incomplete' as const, priority: 2 };
    case 'incomplete':
      return { status: 'incomplete' as const, priority: 1 };
    case 'canceled':
      return { status: 'canceled' as const, priority: 0 };
    case 'incomplete_expired':
    case 'trial_ended':
      return { status: 'expired' as const, priority: 0 };
  }
}

export function changedFields<T extends Record<string, unknown>>(current: T, next: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => current[key] !== value)
  ) as Partial<T>;
}

async function writeSubscription(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  row: Doc<'payment_subscriptions'> | null,
  snapshot: CanonicalSnapshot,
  userId: Id<'users'>,
  planKey: Doc<'payment_subscriptions'>['planKey'],
  terminal: boolean
): Promise<Id<'payment_subscriptions'>> {
  const projected = projectStatus(snapshot.rawStatus, terminal);
  const fields = {
    productId: snapshot.productId,
    planKey,
    providerStatus: snapshot.rawStatus,
    status: projected.status,
    currentPeriodEnd: snapshot.currentPeriodEnd,
    endedAt: snapshot.endedAt,
    cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
    revoked: terminal,
    priority: projected.priority,
  };
  if (!row)
    return ctx.db.insert('payment_subscriptions', {
      ...paymentScope,
      userId,
      subscriptionId: snapshot.subscriptionId,
      customerId: snapshot.customerId,
      createdAt: snapshot.createdAt,
      updatedAt: Date.now(),
      ...fields,
    });
  const changes = changedFields(row, fields as Record<string, unknown>);
  if (Object.keys(changes).length)
    await ctx.db.patch('payment_subscriptions', row._id, { ...changes, updatedAt: Date.now() });
  return row._id;
}

async function insertReceipt(
  ctx: MutationCtx,
  paymentScope: PaymentScope,
  webhookId: string,
  outcome: 'accepted' | 'stale',
  cursor?: Doc<'payment_webhookEvents'>['cursor']
) {
  return ctx.db.insert('payment_webhookEvents', {
    ...paymentScope,
    webhookId,
    outcome,
    ...(cursor ? { cursor } : {}),
  });
}

/** Apply Stripe's authoritative snapshot and exact checkout settlement in one transaction. */
// fallow-ignore-next-line complexity
export async function reconcileStripeSnapshot(
  ctx: MutationCtx,
  config: ActivePaymentsConfig,
  notice: StripeNotice,
  snapshot: StripeSnapshot,
  fence: Id<'payment_webhookEvents'> | null
): Promise<'applied' | 'duplicate' | 'stale' | 'unmatched' | 'config_changed' | 'busy'> {
  const current = await ctx.db.get('payment_providerConfigs', config._id);
  if (!current || current.revision !== config.revision || !current.enabled) return 'config_changed';
  const paymentScope = scope(config);
  if (await findReceipt(ctx, paymentScope, notice.webhookId)) return 'duplicate';
  const row = await findSubscription(ctx, paymentScope, snapshot.subscriptionId);
  if (row && row.customerId !== snapshot.customerId) return 'unmatched';
  const canonical: CanonicalSnapshot = { ...snapshot, externalUserId: null };
  const userId = await resolveOwner(ctx, paymentScope, canonical, row);
  const planKey = retainPlan(config, row, snapshot.productId);
  if (!userId || !planKey) return 'unmatched';
  const newest = row ? await findNewestCursor(ctx, row._id) : null;
  if ((newest?._id ?? null) !== fence) return 'busy';
  const terminal =
    snapshot.rawStatus === 'incomplete_expired' ||
    (snapshot.rawStatus === 'canceled' &&
      (snapshot.endedAt !== null || notice.type === 'customer.subscription.deleted'));
  if (
    (newest?.cursor?.terminalRank && !terminal) ||
    (row?.priority === 0 &&
      snapshot.rawStatus !== 'canceled' &&
      snapshot.rawStatus !== 'incomplete_expired')
  ) {
    await insertReceipt(ctx, paymentScope, notice.webhookId, 'stale');
    return 'stale';
  }
  const subscriptionId = await writeSubscription(
    ctx,
    paymentScope,
    row,
    canonical,
    userId,
    planKey,
    terminal
  );
  const providerRevisionUs = (newest?.cursor?.providerRevisionUs ?? 0) + 1;
  const eventUs = notice.createdSeconds * 1_000_000;
  if (!Number.isSafeInteger(eventUs)) return 'unmatched';
  await insertReceipt(ctx, paymentScope, notice.webhookId, 'accepted', {
    subscription: subscriptionId,
    providerRevisionUs,
    eventUs,
    terminalRank: terminal ? 1 : 0,
  });
  if (notice.type === 'checkout.session.completed' && notice.hint)
    await settleCompletedCheckout(ctx, {
      userId,
      scope: paymentScope,
      checkoutId: notice.hint.sessionId,
    });
  return 'applied';
}
