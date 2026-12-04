/** Database helpers for one durable checkout reservation per user. */
import type { PaymentScope } from './config';
import type { PaymentPlanKey } from '../../config/paymentPlans';
import type { Id } from '../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { appError } from '../errors/appError';

const inProgress = () =>
  appError('CONFLICT', 'Checkout is already in progress. Try again shortly.', {
    reason: 'checkout_in_progress',
  });

const contextChanged = () =>
  appError('CONFLICT', 'Billing settings changed. Try again.', { reason: 'context_changed' });

/** Returns the single durable attempt for a user. */
export function getAttempt(ctx: QueryCtx | MutationCtx, userId: Id<'users'>) {
  return ctx.db
    .query('payment_checkoutAttempts')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique();
}

/** Retire only the issued reservation for the exact completed provider session and scope. */
// fallow-ignore-next-line complexity
export async function settleCompletedCheckout(
  ctx: MutationCtx,
  args: { userId: Id<'users'>; scope: PaymentScope; checkoutId: string }
): Promise<boolean> {
  const row = await getAttempt(ctx, args.userId);
  if (
    !row ||
    row.state.phase !== 'issued' ||
    row.state.checkoutId !== args.checkoutId ||
    row.provider !== args.scope.provider ||
    row.environment !== args.scope.environment ||
    row.organizationId !== args.scope.organizationId ||
    row.userId !== args.userId
  )
    return false;
  await ctx.db.delete('payment_checkoutAttempts', row._id);
  return true;
}

/** Claims an unreserved user slot or replaces an expired creating claim. */
export async function claimAttempt(
  ctx: MutationCtx,
  args: {
    userId: Id<'users'>;
    scope: PaymentScope;
    planKey: PaymentPlanKey;
    catalogId: string;
    now: number;
  }
): Promise<{ claimId: Id<'payment_checkoutAttempts'> }> {
  const existing = await getAttempt(ctx, args.userId);
  if (existing) {
    if (existing.state.phase !== 'creating' || existing.state.claimUntil > args.now) {
      throw inProgress();
    }
    await ctx.db.delete('payment_checkoutAttempts', existing._id);
  }
  const claimId = await ctx.db.insert('payment_checkoutAttempts', {
    userId: args.userId,
    ...args.scope,
    planKey: args.planKey,
    catalogId: args.catalogId,
    state: { phase: 'creating', claimUntil: args.now + 30_000 },
  });
  return { claimId };
}

/** Issues a provider checkout only while its exact creating claim remains current. */
export async function issueAttempt(
  ctx: MutationCtx,
  claimId: Id<'payment_checkoutAttempts'>,
  userId: Id<'users'>,
  value: { checkoutId: string; expiresAt: number }
): Promise<void> {
  const row = await ctx.db.get('payment_checkoutAttempts', claimId);
  if (!row || row.userId !== userId || row.state.phase !== 'creating') throw contextChanged();
  await ctx.db.patch('payment_checkoutAttempts', claimId, { state: { phase: 'issued', ...value } });
}

/** Deletes only the matching user's creating claim. */
export async function releaseClaim(
  ctx: MutationCtx,
  claimId: Id<'payment_checkoutAttempts'>,
  userId: Id<'users'>
): Promise<void> {
  const row = await ctx.db.get('payment_checkoutAttempts', claimId);
  if (row?.userId === userId && row.state.phase === 'creating')
    await ctx.db.delete('payment_checkoutAttempts', claimId);
}

/** Replaces the exact issued attempt with a fresh creating claim. */
export async function replaceIssued(
  ctx: MutationCtx,
  issuedId: Id<'payment_checkoutAttempts'>,
  userId: Id<'users'>,
  next: { scope: PaymentScope; planKey: PaymentPlanKey; catalogId: string; now: number }
): Promise<{ claimId: Id<'payment_checkoutAttempts'> }> {
  const row = await ctx.db.get('payment_checkoutAttempts', issuedId);
  if (!row || row.userId !== userId || row.state.phase !== 'issued') throw contextChanged();
  await ctx.db.delete('payment_checkoutAttempts', issuedId);
  const claimId = await ctx.db.insert('payment_checkoutAttempts', {
    userId,
    ...next.scope,
    planKey: next.planKey,
    catalogId: next.catalogId,
    state: { phase: 'creating', claimUntil: next.now + 30_000 },
  });
  return { claimId };
}
