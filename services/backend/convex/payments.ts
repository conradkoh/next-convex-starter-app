/**
 * Public subscription operations for signed-in users.
 *
 * Reads return only the caller's own ranked row. Actions create hosted links with
 * server-owned product and customer values. Neither action writes local state. Provider
 * credentials stay inside the action boundary, in the internal context read.
 */
import { v, type Infer } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { featureFlags } from '../config/featureFlags';
import { PAYMENT_PLANS, type PaymentPlanKey } from '../config/paymentPlans';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { action, internalQuery, query } from './_generated/server';
import { requireAuthUser, requireAuthUserId } from '../modules/auth/session';
import { appError } from '../modules/errors/appError';
import {
  findCurrentSubscription,
  requirePaymentsConfig,
  scope,
  type ActivePaymentsConfig,
  type PaymentEnvironment,
  type polarStatus,
  type subscriptionStatus,
} from '../modules/payments/config';
import { createPolarCheckout, createPolarCustomerSession } from '../modules/payments/polar';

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

/** Operation that the action asks the internal context to validate. */
const operationArg = v.union(
  v.object({ kind: v.literal('checkout'), planKey: v.string() }),
  v.object({ kind: v.literal('portal') })
);

/** Server-validated fields for one action. Credentials are included for the outbound call only. */
type BaseActionContext = {
  configId: Id<'payment_providerConfigs'>;
  revision: number;
  environment: PaymentEnvironment;
  organizationId: string;
  accessToken: string;
  appOrigin: string;
  userId: Id<'users'>;
};

/** Checkout context. Carries the selected plan, its product, and the user's email. */
type CheckoutContext = {
  kind: 'checkout';
  planKey: PaymentPlanKey;
  productId: string;
  email: string;
};

/** Portal context. Carries the customer ID from the owner's ranked row. */
type PortalContext = { kind: 'portal'; customerId: string };

type ActionContext = BaseActionContext & { operation: CheckoutContext | PortalContext };

/** Returns true for a plan key from the catalog. Inherited object keys are rejected. */
function isPlanKey(value: string): value is PaymentPlanKey {
  return Object.prototype.hasOwnProperty.call(PAYMENT_PLANS, value);
}

/** Maps the ranked row to the browser summary. Derives checkout eligibility from priority zero. */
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

/** Returns the caller's highest-ranked subscription in the active scope, or null. */
export const getCurrentSubscription = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args): Promise<CurrentSubscription | null> => {
    const config = await requirePaymentsConfig(ctx);
    const userId = await requireAuthUserId(ctx, args);
    const row = await findCurrentSubscription(ctx, scope(config), userId);
    return row ? toCurrentSubscription(row) : null;
  },
});

/** Builds the server-owned fields that every action context shares. */
function baseContext(config: ActivePaymentsConfig, userId: Id<'users'>): BaseActionContext {
  return {
    configId: config._id,
    revision: config.revision,
    environment: config.environment,
    organizationId: config.organizationId,
    accessToken: config.accessToken,
    appOrigin: config.appOrigin,
    userId,
  };
}

/**
 * Returns the portal context. The customer comes from the ranked row, terminal rows included.
 * Throws `NOT_FOUND` when the user has no linked customer in this scope.
 */
function portalContext(
  base: BaseActionContext,
  current: Doc<'payment_subscriptions'> | null
): ActionContext {
  if (!current) {
    throw appError('NOT_FOUND', 'Billing account was not found.', {
      reason: 'billing_customer_missing',
    });
  }
  return { ...base, operation: { kind: 'portal', customerId: current.customerId } };
}

/**
 * Returns the checkout context for one catalog plan. Rejects an unknown plan, a missing
 * email, and an existing nonterminal subscription before any provider call.
 */
// fallow-ignore-next-line complexity
function checkoutContext(
  base: BaseActionContext,
  config: ActivePaymentsConfig,
  current: Doc<'payment_subscriptions'> | null,
  user: Doc<'users'> & { type: 'full' },
  requestedPlan: string
): ActionContext {
  if (!isPlanKey(requestedPlan)) {
    throw appError('INVALID_INPUT', 'Choose a valid plan.', { field: 'planKey' });
  }
  const email = user.email.trim();
  if (!email) {
    throw appError('FORBIDDEN', 'Add an email address to your account before subscribing.', {
      reason: 'email_missing',
    });
  }
  if (current && current.priority > 0) {
    throw appError('CONFLICT', 'You already have an active subscription.', {
      reason: 'existing_subscription',
    });
  }
  return {
    ...base,
    operation: {
      kind: 'checkout',
      planKey: requestedPlan,
      productId: config.productIds[requestedPlan],
      email,
    },
  };
}

/**
 * Validates one action request and returns the server-owned values it needs.
 * Reads the configuration and the ranked row, applies the checkout-only login gate,
 * and rejects anonymous, unknown, or ineligible requests before any provider call.
 */
export const getActionContext = internalQuery({
  args: {
    ...SessionIdArg,
    operation: operationArg,
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args): Promise<ActionContext> => {
    const config = await requirePaymentsConfig(ctx);
    if (args.operation.kind === 'checkout' && featureFlags.disableLogin) {
      throw appError('FEATURE_DISABLED', 'Login functionality is currently disabled');
    }
    const user = await requireAuthUser(ctx, args);
    if (user.type !== 'full') {
      throw appError('FORBIDDEN', 'Sign in with a full account to manage billing.', {
        reason: 'anonymous_user',
      });
    }
    const current = await findCurrentSubscription(ctx, scope(config), user._id);
    const base = baseContext(config, user._id);
    if (args.operation.kind === 'portal') return portalContext(base, current);
    return checkoutContext(base, config, current, user, args.operation.planKey);
  },
});

/**
 * Returns true when the second read matches the first. Compares the configuration revision,
 * the user, and the fields that the provider request depends on.
 */
// fallow-ignore-next-line complexity
function isSameContext(first: ActionContext, second: ActionContext): boolean {
  if (
    first.configId !== second.configId ||
    first.revision !== second.revision ||
    first.userId !== second.userId
  ) {
    return false;
  }
  const a = first.operation;
  const b = second.operation;
  if (a.kind === 'checkout' && b.kind === 'checkout') {
    return a.planKey === b.planKey && a.productId === b.productId && a.email === b.email;
  }
  if (a.kind === 'portal' && b.kind === 'portal') {
    return a.customerId === b.customerId;
  }
  return false;
}

/** Thrown when the context changed while the provider request was in flight. */
function changedDuringRequest() {
  return appError('CONFLICT', 'Billing settings changed. Try again.', {
    reason: 'context_changed',
  });
}

/**
 * Returns a hosted checkout URL for one catalog plan. The product, price, and customer
 * are server-owned. The URL is released only after a second eligibility read.
 */
export const createCheckout = action({
  args: {
    ...SessionIdArg,
    planKey: v.string(),
  },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const first = await ctx.runQuery(internal.payments.getActionContext, {
      sessionId: args.sessionId,
      operation: { kind: 'checkout', planKey: args.planKey },
    });
    if (first.operation.kind !== 'checkout') {
      throw new Error('Checkout context returned a different operation.');
    }
    const selected = first.operation;
    const productIds: Partial<Record<PaymentPlanKey, string>> = {};
    productIds[selected.planKey] = selected.productId;

    const { url } = await createPolarCheckout(
      {
        environment: first.environment,
        organizationId: first.organizationId,
        accessToken: first.accessToken,
        appOrigin: first.appOrigin,
        productIds,
      },
      { planKey: selected.planKey, userId: first.userId, email: selected.email }
    );

    const second = await ctx.runQuery(internal.payments.getActionContext, {
      sessionId: args.sessionId,
      operation: { kind: 'checkout', planKey: args.planKey },
    });
    if (!isSameContext(first, second)) throw changedDuringRequest();
    return { url };
  },
});

/**
 * Returns a customer portal URL for the caller's reconciled customer, including a
 * terminal row. The URL is released only after a second eligibility read.
 */
export const createCustomerSession = action({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const first = await ctx.runQuery(internal.payments.getActionContext, {
      sessionId: args.sessionId,
      operation: { kind: 'portal' },
    });
    if (first.operation.kind !== 'portal') {
      throw new Error('Portal context returned a different operation.');
    }
    const { customerId } = first.operation;

    const { url } = await createPolarCustomerSession(
      {
        environment: first.environment,
        organizationId: first.organizationId,
        accessToken: first.accessToken,
        appOrigin: first.appOrigin,
      },
      { customerId }
    );

    const second = await ctx.runQuery(internal.payments.getActionContext, {
      sessionId: args.sessionId,
      operation: { kind: 'portal' },
    });
    if (!isSameContext(first, second)) throw changedDuringRequest();
    return { url };
  },
});
