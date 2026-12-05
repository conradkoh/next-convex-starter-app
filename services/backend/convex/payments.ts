/** Public subscription operations for signed-in users. Provider credentials stay internal. */
import { v, type Infer } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { featureFlags } from '../config/featureFlags';
import { PAYMENT_PLANS, type PaymentPlanKey } from '../config/paymentPlans';
import type { PaymentProvider } from '../config/paymentProviders';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { action, internalMutation, internalQuery, query } from './_generated/server';
import type { ActionCtx, MutationCtx, QueryCtx } from './_generated/server';
import { requireAuthUser, requireAuthUserId } from '../modules/auth/session';
import { appError } from '../modules/errors/appError';
import { paymentAdapter } from '../modules/payments/adapter';
import {
  claimAttempt,
  getAttempt,
  issueAttempt,
  releaseClaim,
  replaceIssued,
} from '../modules/payments/checkoutAttempts';
import {
  findCurrentSubscription,
  getReadyProviderConfig,
  paymentPlanKey,
  readProviderSelection,
  requirePaymentsConfig,
  requirePaymentsSetupEnabled,
  scope,
} from '../modules/payments/config';
import type {
  ActivePaymentsConfig,
  polarStatus,
  subscriptionStatus,
} from '../modules/payments/config';

/** Browser-safe subscription summary. It carries no provider or customer identifiers. */
export type CurrentSubscription = {
  planKey: PaymentPlanKey;
  status: Infer<typeof subscriptionStatus>;
  providerStatus: Infer<typeof polarStatus>;
  currentPeriodEnd: number;
  endedAt: number | null;
  cancelAtPeriodEnd: boolean;
  canStartCheckout: boolean;
};

export type BillingCard = CurrentSubscription & {
  provider: PaymentProvider;
  environment: 'sandbox' | 'production';
  subscriptionRef: Id<'payment_subscriptions'>;
  manageAvailable: boolean;
};
export type BillingSubscriptions = { cards: BillingCard[]; hasBlockingSubscription: boolean };

type CheckoutFingerprint = {
  activeProvider: PaymentProvider;
  selectionRevision: string | null;
  configId: Id<'payment_providerConfigs'>;
  configRevision: number;
  userId: Id<'users'>;
  planKey: PaymentPlanKey;
  catalogId: string;
  email: string;
};

type Eligible = {
  user: Doc<'users'> & { type: 'full' };
  config: ActivePaymentsConfig;
  expected: CheckoutFingerprint;
  selection: { activeProvider: PaymentProvider | null; revision: string | null; explicit: boolean };
};

type PreparedCheckout =
  | (Eligible & { kind: 'create'; claimId: Id<'payment_checkoutAttempts'> })
  | (Eligible & {
      kind: 'inspect';
      attemptId: Id<'payment_checkoutAttempts'>;
      checkoutId: string;
      expiresAt: number;
      catalogId: string;
      resumeAllowed: boolean;
      inspectionConfig: ActivePaymentsConfig;
    });
type ResolvedCheckout =
  Exclude<PreparedCheckout, { kind: 'inspect' }> | { kind: 'resume'; url: string };
type CheckoutArgs = { sessionId: Infer<typeof SessionIdArg.sessionId>; planKey: string };

async function requireBillingUser(
  ctx: QueryCtx | MutationCtx,
  args: { sessionId: Infer<typeof SessionIdArg.sessionId> }
) {
  const user = await requireAuthUser(ctx, args);
  if (user.type !== 'full')
    throw appError('FORBIDDEN', 'Sign in with a full account to manage billing.', {
      reason: 'anonymous_user',
    });
  return user as Doc<'users'> & { type: 'full' };
}

async function requireEligibleProvider(ctx: QueryCtx | MutationCtx) {
  const selection = await readProviderSelection(ctx);
  const provider = selection.activeProvider;
  const config = provider ? await getReadyProviderConfig(ctx, provider) : null;
  if (!config) throw appError('FEATURE_DISABLED', 'Payments are disabled.');
  return { selection, config };
}

async function requireNoBlockingSubscription(ctx: QueryCtx | MutationCtx, userId: Id<'users'>) {
  for (const provider of ['polar', 'stripe'] as const) {
    const current = await ctx.db
      .query('payment_subscriptions')
      .withIndex('by_user_provider_priority', (q) =>
        q.eq('userId', userId).eq('provider', provider)
      )
      .order('desc')
      .first();
    if (current && current.priority > 0)
      throw appError('CONFLICT', 'You already have an active subscription.', {
        reason: 'existing_subscription',
      });
  }
}

async function claimEligibleAttempt(ctx: MutationCtx, eligible: Eligible) {
  const claim = await claimAttempt(ctx, {
    userId: eligible.user._id,
    scope: scope(eligible.config),
    planKey: eligible.expected.planKey,
    catalogId: eligible.expected.catalogId,
    now: Date.now(),
  });
  return { kind: 'create' as const, ...eligible, claimId: claim.claimId };
}

type CheckoutAttempt = NonNullable<Awaited<ReturnType<typeof getAttempt>>>;

function sameAttemptTarget(attempt: CheckoutAttempt, eligible: Eligible): boolean {
  return (
    attempt.provider === eligible.config.provider &&
    attempt.environment === eligible.config.environment &&
    attempt.organizationId === eligible.config.organizationId &&
    attempt.planKey === eligible.expected.planKey &&
    attempt.catalogId === eligible.expected.catalogId
  );
}

function requireInspectConfig(
  config: ActivePaymentsConfig | null,
  attempt: CheckoutAttempt
): ActivePaymentsConfig {
  if (
    !config ||
    config.environment !== attempt.environment ||
    config.organizationId !== attempt.organizationId
  )
    throw checkoutInProgress();
  return config;
}

async function inspectIssuedAttempt(
  ctx: MutationCtx,
  eligible: Eligible,
  attempt: CheckoutAttempt
) {
  if (attempt.state.phase !== 'issued') throw checkoutInProgress();
  const sameTarget = sameAttemptTarget(attempt, eligible);
  if (!sameTarget && attempt.state.expiresAt > Date.now()) throw checkoutInProgress();
  const oldConfig = requireInspectConfig(
    await getReadyProviderConfig(ctx, attempt.provider),
    attempt
  );
  return {
    kind: 'inspect' as const,
    ...eligible,
    attemptId: attempt._id,
    checkoutId: attempt.state.checkoutId,
    expiresAt: attempt.state.expiresAt,
    catalogId: attempt.catalogId,
    resumeAllowed: sameTarget && oldConfig._id === eligible.config._id,
    inspectionConfig: oldConfig,
  };
}

async function prepareAttempt(ctx: MutationCtx, eligible: Eligible) {
  const attempt = await getAttempt(ctx, eligible.user._id);
  if (!attempt) return claimEligibleAttempt(ctx, eligible);
  if (attempt.state.phase === 'creating') {
    if (attempt.state.claimUntil > Date.now()) throw checkoutInProgress();
    await ctx.db.delete('payment_checkoutAttempts', attempt._id);
    return claimEligibleAttempt(ctx, eligible);
  }
  return inspectIssuedAttempt(ctx, eligible, attempt);
}

async function assertCheckoutContext(
  ctx: MutationCtx,
  args: Parameters<typeof assertCheckoutEligible>[1] & { expected: CheckoutFingerprint }
): Promise<Eligible> {
  const eligible = await assertCheckoutEligible(ctx, args);
  if (!sameFingerprint(eligible.expected, args.expected)) throw changedDuringRequest();
  return eligible;
}

async function inspectExistingCheckout(
  ctx: ActionCtx,
  args: CheckoutArgs,
  prepared: Extract<PreparedCheckout, { kind: 'inspect' }>
): Promise<ResolvedCheckout> {
  const inspection = await paymentAdapter(prepared.inspectionConfig.provider)
    .readCheckout(prepared.inspectionConfig, {
      checkoutId: prepared.checkoutId,
      userId: prepared.user._id,
      catalogId: prepared.catalogId,
      planKey: prepared.expected.planKey,
    })
    .catch(() => {
      throw checkoutInProgress();
    });
  if (inspection.kind === 'open') {
    if (!prepared.resumeAllowed) throw checkoutInProgress();
    await ctx.runMutation(internal.payments.verifyResume, {
      sessionId: args.sessionId,
      planKey: args.planKey,
      issuedId: prepared.attemptId,
      expected: prepared.expected,
      previousConfigId: prepared.inspectionConfig._id,
      previousConfigRevision: prepared.inspectionConfig.revision,
      checkoutId: prepared.checkoutId,
    });
    return { kind: 'resume', url: inspection.url };
  }
  if (inspection.kind === 'completed') {
    const ownership = await ctx.runQuery(internal.payments.getCompletedCheckoutOwnership, {
      sessionId: args.sessionId,
      attemptId: prepared.attemptId,
      subscriptionId: inspection.subscriptionId,
    });
    if (!ownership.ownedTerminal) throw checkoutInProgress();
  } else if (inspection.kind !== 'not_payable') {
    throw checkoutInProgress();
  }
  const replacement = await ctx.runMutation(internal.payments.replaceExpiredCheckout, {
    sessionId: args.sessionId,
    planKey: args.planKey,
    issuedId: prepared.attemptId,
    expected: prepared.expected,
    previousConfigId: prepared.inspectionConfig._id,
    previousConfigRevision: prepared.inspectionConfig.revision,
    checkoutId: prepared.checkoutId,
  });
  return { kind: 'create', ...replacement };
}

async function createHostedCheckout(
  ctx: ActionCtx,
  args: CheckoutArgs,
  prepared: Extract<PreparedCheckout, { kind: 'create' }>
): Promise<{ url: string }> {
  const adapter = paymentAdapter(prepared.config.provider);
  let released = false;
  try {
    const hosted = await adapter.createCheckout(prepared.config, {
      planKey: prepared.expected.planKey,
      userId: prepared.user._id,
      email: prepared.expected.email,
      attemptId: prepared.claimId,
    });
    await ctx.runMutation(internal.payments.completeCheckout, {
      sessionId: args.sessionId,
      planKey: args.planKey,
      claimId: prepared.claimId,
      expected: prepared.expected,
      hosted: { checkoutId: hosted.checkoutId, expiresAt: hosted.expiresAt },
    });
    released = true;
    return { url: hosted.url };
  } finally {
    if (!released)
      await ctx
        .runMutation(internal.payments.abandonCheckout, {
          sessionId: args.sessionId,
          claimId: prepared.claimId,
        })
        .catch(() => undefined);
  }
}

async function verifiedIssuedCheckout(
  ctx: MutationCtx,
  args: {
    issuedId: Id<'payment_checkoutAttempts'>;
    checkoutId: string;
    previousConfigId: Id<'payment_providerConfigs'>;
    previousConfigRevision: number;
  }
): Promise<Doc<'payment_checkoutAttempts'> | null> {
  const attempt = await ctx.db.get('payment_checkoutAttempts', args.issuedId);
  if (!attempt || attempt.state.phase !== 'issued' || attempt.state.checkoutId !== args.checkoutId)
    return null;
  const oldConfig = await getReadyProviderConfig(ctx, attempt.provider);
  if (
    !oldConfig ||
    oldConfig._id !== args.previousConfigId ||
    oldConfig.revision !== args.previousConfigRevision ||
    oldConfig.environment !== attempt.environment ||
    oldConfig.organizationId !== attempt.organizationId
  )
    return null;
  return attempt;
}

const expectedValidator = v.object({
  activeProvider: v.union(v.literal('polar'), v.literal('stripe')),
  selectionRevision: v.union(v.string(), v.null()),
  configId: v.id('payment_providerConfigs'),
  configRevision: v.number(),
  userId: v.id('users'),
  planKey: paymentPlanKey,
  catalogId: v.string(),
  email: v.string(),
});

const issuedCheckoutArgs = {
  ...SessionIdArg,
  planKey: v.string(),
  issuedId: v.id('payment_checkoutAttempts'),
  expected: expectedValidator,
  previousConfigId: v.id('payment_providerConfigs'),
  previousConfigRevision: v.number(),
  checkoutId: v.string(),
};

function isPlanKey(value: string): value is PaymentPlanKey {
  return Object.prototype.hasOwnProperty.call(PAYMENT_PLANS, value);
}

function toCurrentSubscription(row: Doc<'payment_subscriptions'>): CurrentSubscription {
  return {
    planKey: row.planKey,
    status: row.status,
    providerStatus: row.providerStatus,
    currentPeriodEnd: row.currentPeriodEnd,
    endedAt: row.endedAt,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    canStartCheckout: row.priority === 0,
  };
}

/** Reads the legacy Polar-bound subscription projection without changing its public shape. */
export const getCurrentSubscription = query({
  args: { ...SessionIdArg },
  handler: async (ctx, args): Promise<CurrentSubscription | null> => {
    const config = await requirePaymentsConfig(ctx);
    const userId = await requireAuthUserId(ctx, args);
    const row = await findCurrentSubscription(ctx, scope(config), userId);
    return row ? toCurrentSubscription(row) : null;
  },
});

/** Reads one ranked subscription per provider and returns only browser-safe billing fields. */
export const getBillingSubscriptions = query({
  args: { ...SessionIdArg },
  handler: async (ctx, args): Promise<BillingSubscriptions> => {
    requirePaymentsSetupEnabled();
    const user = await requireAuthUser(ctx, args);
    if (user.type !== 'full')
      throw appError('FORBIDDEN', 'Sign in with a full account to manage billing.', {
        reason: 'anonymous_user',
      });
    const [selection, polarRow, stripeRow, polarConfig, stripeConfig] = await Promise.all([
      readProviderSelection(ctx),
      ctx.db
        .query('payment_subscriptions')
        .withIndex('by_user_provider_priority', (q) =>
          q.eq('userId', user._id).eq('provider', 'polar')
        )
        .order('desc')
        .first(),
      ctx.db
        .query('payment_subscriptions')
        .withIndex('by_user_provider_priority', (q) =>
          q.eq('userId', user._id).eq('provider', 'stripe')
        )
        .order('desc')
        .first(),
      getReadyProviderConfig(ctx, 'polar'),
      getReadyProviderConfig(ctx, 'stripe'),
    ]);
    const cards: BillingCard[] = [];
    for (const [row, config] of [
      [polarRow, polarConfig],
      [stripeRow, stripeConfig],
    ] as const) {
      if (!row) continue;
      cards.push({
        ...toCurrentSubscription(row),
        provider: row.provider,
        environment: row.environment,
        subscriptionRef: row._id,
        manageAvailable:
          !!config &&
          config.environment === row.environment &&
          config.organizationId === row.organizationId,
      });
    }
    const rank = (provider: PaymentProvider) =>
      provider === selection.activeProvider ? 0 : provider === 'polar' ? 1 : 2;
    cards.sort((a, b) => rank(a.provider) - rank(b.provider));
    return { cards, hasBlockingSubscription: cards.some((card) => !card.canStartCheckout) };
  },
});

/** Applies checkout gates in the required order and returns the server-owned fingerprint. */
async function assertCheckoutEligible(
  ctx: QueryCtx | MutationCtx,
  args: { sessionId: Infer<typeof SessionIdArg.sessionId>; planKey: string }
): Promise<Eligible> {
  requirePaymentsSetupEnabled();
  if (featureFlags.disableLogin)
    throw appError('FEATURE_DISABLED', 'Login functionality is currently disabled');
  const user = await requireBillingUser(ctx, args);
  const { selection, config } = await requireEligibleProvider(ctx);
  if (!isPlanKey(args.planKey))
    throw appError('INVALID_INPUT', 'Choose a valid plan.', { field: 'planKey' });
  const email = user.email.trim();
  if (!email)
    throw appError('FORBIDDEN', 'Add an email address to your account before subscribing.', {
      reason: 'email_missing',
    });
  await requireNoBlockingSubscription(ctx, user._id);
  const catalogId = config.productIds[args.planKey];
  return {
    user: user as Doc<'users'> & { type: 'full' },
    config,
    selection,
    expected: {
      activeProvider: config.provider,
      selectionRevision: selection.revision,
      configId: config._id,
      configRevision: config.revision,
      userId: user._id,
      planKey: args.planKey,
      catalogId,
      email,
    },
  };
}

function sameFingerprint(a: CheckoutFingerprint, b: CheckoutFingerprint): boolean {
  return (
    a.activeProvider === b.activeProvider &&
    a.selectionRevision === b.selectionRevision &&
    a.configId === b.configId &&
    a.configRevision === b.configRevision &&
    a.userId === b.userId &&
    a.planKey === b.planKey &&
    a.catalogId === b.catalogId &&
    a.email === b.email
  );
}

function changedDuringRequest() {
  return appError('CONFLICT', 'Billing settings changed. Try again.', {
    reason: 'context_changed',
  });
}
function checkoutInProgress() {
  return appError('CONFLICT', 'Checkout is already in progress. Try again shortly.', {
    reason: 'checkout_in_progress',
  });
}

/** Revalidates checkout eligibility, then claims or inspects the user's durable attempt. */
export const prepareCheckout = internalMutation({
  args: { ...SessionIdArg, planKey: v.string() },
  handler: async (ctx, args) => {
    const eligible = await assertCheckoutEligible(ctx, args);
    return prepareAttempt(ctx, eligible);
  },
});

/** Completes a claim only if the active provider, configuration, user, plan, and email still match. */
export const completeCheckout = internalMutation({
  args: {
    ...SessionIdArg,
    planKey: v.string(),
    claimId: v.id('payment_checkoutAttempts'),
    expected: expectedValidator,
    hosted: v.object({ checkoutId: v.string(), expiresAt: v.number() }),
  },
  handler: async (ctx, args): Promise<void> => {
    const eligible = await assertCheckoutContext(ctx, args);
    await issueAttempt(ctx, args.claimId, eligible.user._id, args.hosted);
  },
});

/** Releases a matching creating claim after a failed or rejected provider call. */
export const abandonCheckout = internalMutation({
  args: { ...SessionIdArg, claimId: v.id('payment_checkoutAttempts') },
  handler: async (ctx, args) => {
    const user = await requireAuthUser(ctx, args);
    await releaseClaim(ctx, args.claimId, user._id);
  },
});

/** Replaces one verified expired or safely completed attempt with a fresh claim. */
export const replaceExpiredCheckout = internalMutation({
  args: issuedCheckoutArgs,
  handler: async (ctx, args) => {
    const eligible = await assertCheckoutContext(ctx, args);
    const attempt = await verifiedIssuedCheckout(ctx, args);
    if (!attempt) throw checkoutInProgress();
    const claim = await replaceIssued(ctx, args.issuedId, eligible.user._id, {
      scope: scope(eligible.config),
      planKey: eligible.expected.planKey,
      catalogId: eligible.expected.catalogId,
      now: Date.now(),
    });
    return { ...eligible, claimId: claim.claimId };
  },
});

/** Rechecks the exact issued row and current fingerprint before releasing a resumed URL. */
export const verifyResume = internalMutation({
  args: issuedCheckoutArgs,
  handler: async (ctx, args) => {
    await assertCheckoutContext(ctx, args);
    if (!(await verifiedIssuedCheckout(ctx, args))) throw changedDuringRequest();
    return { ok: true as const };
  },
});

/** Returns an owning subscription's provider credentials only to an internal action. */
export const getPortalContext = internalQuery({
  args: { ...SessionIdArg, subscriptionRef: v.optional(v.id('payment_subscriptions')) },
  handler: async (ctx, args) => {
    requirePaymentsSetupEnabled();
    const user = await requireBillingUser(ctx, args);
    return args.subscriptionRef
      ? getPortalForSubscription(ctx, user._id, args.subscriptionRef)
      : getPortalForCurrentSubscription(ctx, user._id);
  },
});

async function getPortalForSubscription(
  ctx: QueryCtx,
  userId: Id<'users'>,
  subscriptionRef: Id<'payment_subscriptions'>
) {
  const row = await ctx.db.get('payment_subscriptions', subscriptionRef);
  if (!row || row.userId !== userId)
    throw appError('NOT_FOUND', 'Billing account was not found.', {
      reason: 'billing_customer_missing',
    });
  const config = await getReadyProviderConfig(ctx, row.provider);
  if (
    !config ||
    config.environment !== row.environment ||
    config.organizationId !== row.organizationId
  )
    throw appError('FEATURE_DISABLED', 'Payments are disabled.');
  return { config, userId, subscriptionRef: row._id, customerId: row.customerId };
}

async function getPortalForCurrentSubscription(ctx: QueryCtx, userId: Id<'users'>) {
  const selection = await readProviderSelection(ctx);
  const config = selection.activeProvider
    ? await getReadyProviderConfig(ctx, selection.activeProvider)
    : null;
  if (!config) throw appError('FEATURE_DISABLED', 'Payments are disabled.');
  const current = await findCurrentSubscription(ctx, scope(config), userId);
  if (!current)
    throw appError('NOT_FOUND', 'Billing account was not found.', {
      reason: 'billing_customer_missing',
    });
  return { config, userId, subscriptionRef: current._id, customerId: current.customerId };
}

/** Creates or safely resumes one provider checkout. The URL leaves only after final validation. */
export const createCheckout = action({
  args: { ...SessionIdArg, planKey: v.string() },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const initial = await ctx.runMutation(internal.payments.prepareCheckout, args);
    const prepared =
      initial.kind === 'inspect' ? await inspectExistingCheckout(ctx, args, initial) : initial;
    if (prepared.kind === 'resume') return { url: prepared.url };
    return createHostedCheckout(ctx, args, prepared);
  },
});

/** Creates a portal URL for an owned subscription, or the legacy active-scope subscription. */
export const createCustomerSession = action({
  args: { ...SessionIdArg, subscriptionRef: v.optional(v.id('payment_subscriptions')) },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const first = await ctx.runQuery(internal.payments.getPortalContext, args);
    const adapter = paymentAdapter(first.config.provider);
    const { url } = await adapter.createCustomerSession(first.config, {
      customerId: first.customerId,
    });
    const second = await ctx.runQuery(internal.payments.getPortalContext, args);
    if (
      first.config._id !== second.config._id ||
      first.config.revision !== second.config.revision ||
      first.userId !== second.userId ||
      first.subscriptionRef !== second.subscriptionRef ||
      first.customerId !== second.customerId
    )
      throw changedDuringRequest();
    return { url };
  },
});

/** Checks whether a provider-completed checkout is already represented by an owned terminal row. */
export const getCompletedCheckoutOwnership = internalQuery({
  args: {
    ...SessionIdArg,
    attemptId: v.id('payment_checkoutAttempts'),
    subscriptionId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthUser(ctx, args);
    const attempt = await ctx.db.get('payment_checkoutAttempts', args.attemptId);
    if (!attempt || attempt.userId !== user._id || attempt.state.phase !== 'issued')
      return { ownedTerminal: false };
    const row = await ctx.db
      .query('payment_subscriptions')
      .withIndex('by_scope_subscription', (q) =>
        q
          .eq('provider', attempt.provider)
          .eq('environment', attempt.environment)
          .eq('organizationId', attempt.organizationId)
          .eq('subscriptionId', args.subscriptionId)
      )
      .unique();
    return { ownedTerminal: !!row && row.userId === user._id && row.priority === 0 };
  },
});
