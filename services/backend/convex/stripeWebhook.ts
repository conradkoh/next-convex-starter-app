import { ConvexError, v } from 'convex/values';

import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { httpAction, internalMutation, internalQuery } from './_generated/server';
import {
  getReadyProviderConfig,
  requirePaymentsSetupEnabled,
  scope,
  type ActivePaymentsConfig,
} from '../modules/payments/config';
import {
  findNewestCursor,
  findReceipt,
  findSubscription,
  reconcileStripeSnapshot,
} from '../modules/payments/reconcile';
import { readStripeSubscriptionSnapshot } from '../modules/payments/stripe';
import { readStripeWebhook, stripeNotice, stripeSnapshot } from '../modules/payments/stripeWebhook';
import type { StripeNotice, StripeSnapshot } from '../modules/payments/stripeWebhook';

function bodyless(status: number) {
  return new Response(null, { status });
}
function featureDisabled(error: unknown) {
  return (
    error instanceof ConvexError && (error.data as { code?: unknown })?.code === 'FEATURE_DISABLED'
  );
}

const OUTCOME_STATUS: Record<
  'applied' | 'duplicate' | 'stale' | 'unmatched' | 'config_changed' | 'busy',
  number
> = {
  applied: 204,
  duplicate: 204,
  stale: 204,
  unmatched: 202,
  config_changed: 503,
  busy: 503,
};

export const getVerificationConfig = internalQuery({
  args: {},
  handler: async (
    ctx
  ): Promise<{
    configId: Id<'payment_providerConfigs'>;
    revision: number;
    environment: 'sandbox' | 'production';
    organizationId: string;
    webhookSecret: string;
  } | null> => {
    try {
      requirePaymentsSetupEnabled();
      const config = await getReadyProviderConfig(ctx, 'stripe');
      return config
        ? {
            configId: config._id,
            revision: config.revision,
            environment: config.environment,
            organizationId: config.organizationId,
            webhookSecret: config.webhookSecret,
          }
        : null;
    } catch (error) {
      if (featureDisabled(error)) return null;
      throw error;
    }
  },
});

export const prepareEvent = internalQuery({
  args: {
    configId: v.id('payment_providerConfigs'),
    revision: v.number(),
    webhookId: v.string(),
    subscriptionId: v.string(),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | { kind: 'duplicate' }
    | { kind: 'config_changed' }
    | {
        kind: 'ready';
        fence: Id<'payment_webhookEvents'> | null;
        config: ActivePaymentsConfig;
        knownPriceId: string | null;
      }
  > => {
    requirePaymentsSetupEnabled();
    const config = await getReadyProviderConfig(ctx, 'stripe');
    if (!matchesWebhookConfig(config, args.configId, args.revision))
      return { kind: 'config_changed' };
    return prepareMatchingEvent(ctx, config, args.webhookId, args.subscriptionId);
  },
});

function matchesWebhookConfig(
  config: ActivePaymentsConfig | null,
  configId: Id<'payment_providerConfigs'>,
  revision: number
): config is ActivePaymentsConfig {
  return !!config && config._id === configId && config.revision === revision;
}

async function prepareMatchingEvent(
  ctx: Parameters<typeof findReceipt>[0],
  config: ActivePaymentsConfig,
  webhookId: string,
  subscriptionId: string
) {
  const paymentScope = scope(config);
  if (await findReceipt(ctx, paymentScope, webhookId)) return { kind: 'duplicate' as const };
  const row = await findSubscription(ctx, paymentScope, subscriptionId);
  const cursor = row ? await findNewestCursor(ctx, row._id) : null;
  return {
    kind: 'ready' as const,
    fence: cursor?._id ?? null,
    config,
    knownPriceId: row?.productId ?? null,
  };
}

export const applyEvent = internalMutation({
  args: {
    configId: v.id('payment_providerConfigs'),
    revision: v.number(),
    notice: stripeNotice,
    fence: v.union(v.id('payment_webhookEvents'), v.null()),
    snapshot: stripeSnapshot,
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    outcome: 'applied' | 'duplicate' | 'stale' | 'unmatched' | 'config_changed' | 'busy';
  }> => {
    requirePaymentsSetupEnabled();
    const config = await getReadyProviderConfig(ctx, 'stripe');
    if (!config || config._id !== args.configId || config.revision !== args.revision)
      return { outcome: 'config_changed' };
    const outcome = await reconcileStripeSnapshot(
      ctx,
      config,
      args.notice as StripeNotice,
      args.snapshot as StripeSnapshot,
      args.fence
    );
    return { outcome };
  },
});

// fallow-ignore-next-line complexity
export const receive = httpAction(async (ctx, request): Promise<Response> => {
  let verification: {
    configId: Id<'payment_providerConfigs'>;
    revision: number;
    environment: 'sandbox' | 'production';
    organizationId: string;
    webhookSecret: string;
  } | null;
  try {
    verification = await ctx.runQuery(internal.stripeWebhook.getVerificationConfig, {});
  } catch {
    return bodyless(503);
  }
  if (!verification) return bodyless(404);
  const parsed = await readStripeWebhook(request, verification);
  if (parsed.kind === 'reject') return bodyless(parsed.status);
  if (parsed.kind === 'ignore') return bodyless(202);
  let prepared:
    | { kind: 'duplicate' }
    | { kind: 'config_changed' }
    | {
        kind: 'ready';
        fence: Id<'payment_webhookEvents'> | null;
        config: ActivePaymentsConfig;
        knownPriceId: string | null;
      };
  try {
    prepared = await ctx.runQuery(internal.stripeWebhook.prepareEvent, {
      configId: verification.configId,
      revision: verification.revision,
      webhookId: parsed.notice.webhookId,
      subscriptionId: parsed.notice.subscriptionId,
    });
  } catch {
    return bodyless(503);
  }
  if (prepared.kind === 'duplicate') return bodyless(204);
  if (prepared.kind === 'config_changed') return bodyless(503);
  const read = await readStripeSubscriptionSnapshot(
    prepared.config,
    parsed.notice,
    prepared.knownPriceId ?? undefined
  );
  if (read.kind === 'retryable') return bodyless(503);
  if (read.kind === 'unmatched') return bodyless(202);
  let result: {
    outcome: 'applied' | 'duplicate' | 'stale' | 'unmatched' | 'config_changed' | 'busy';
  };
  try {
    result = await ctx.runMutation(internal.stripeWebhook.applyEvent, {
      configId: verification.configId,
      revision: verification.revision,
      notice: parsed.notice,
      fence: prepared.fence,
      snapshot: read.snapshot,
    });
  } catch {
    return bodyless(503);
  }
  return bodyless(OUTCOME_STATUS[result.outcome]);
});
