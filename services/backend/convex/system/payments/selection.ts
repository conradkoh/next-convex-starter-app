import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { PaymentProvider } from '../../../config/paymentProviders';
import { appError } from '../../../modules/errors/appError';
import { requirePaymentsAdmin } from '../../../modules/payments/adminConfig';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import {
  configRevision,
  getProviderConfig,
  normalizeStoredConfigFor,
  providerReadiness,
  readProviderSelection,
  requireConfigRevision,
} from '../../../modules/payments/config';
import { mutation, query, type MutationCtx } from '../../_generated/server';

type ProviderState = {
  readiness: 'unconfigured' | 'disabled' | 'enabled';
  configRevision: string | null;
  hasNonterminalSubscriptions: boolean;
};
export type AdminProviderSelection = {
  activeProvider: PaymentProvider | null;
  selectionRevision: string | null;
  providers: Record<PaymentProvider, ProviderState>;
};

async function stateFor(
  ctx: Parameters<typeof getProviderConfig>[0],
  provider: PaymentProvider
): Promise<ProviderState> {
  const row = await getProviderConfig(ctx, provider);
  const readiness = providerReadiness(row);
  const hasNonterminalSubscriptions = row
    ? Boolean(
        await ctx.db
          .query('payment_subscriptions')
          .withIndex('by_scope_priority', (q) =>
            q
              .eq('provider', provider)
              .eq('environment', row.environment)
              .eq('organizationId', row.organizationId)
              .gt('priority', 0)
          )
          .first()
      )
    : false;
  return { readiness, configRevision: configRevision(row), hasNonterminalSubscriptions };
}

function requireConfirmedSelection(confirmed: boolean): void {
  if (!confirmed)
    throw appError('INVALID_INPUT', 'Confirm the active payment provider change.', {
      field: 'activeProvider',
    });
}

function requireCurrentSelection(
  expectedProvider: PaymentProvider | null,
  expectedRevision: string | null,
  current: Awaited<ReturnType<typeof readProviderSelection>>
): void {
  if (expectedProvider !== current.activeProvider || expectedRevision !== current.revision)
    throw appError('CONFLICT', 'Payment provider selection changed. Reload and try again.');
}

async function requireSelectableProvider(
  ctx: Parameters<typeof getProviderConfig>[0],
  args: {
    provider: PaymentProvider;
    expectedRevision: string | null;
  }
) {
  const target = await getProviderConfig(ctx, args.provider);
  requireConfigRevision(target, args.expectedRevision);
  if (!target || !target.enabled || !normalizeStoredConfigFor(target)) {
    throw appError(
      'INVALID_INPUT',
      `Save and enable a complete ${args.provider === 'polar' ? 'Polar' : 'Stripe'} configuration before selecting it.`,
      { field: 'activeProvider' }
    );
  }
}

async function writeActiveProvider(
  ctx: MutationCtx,
  provider: PaymentProvider,
  userId: Awaited<ReturnType<typeof requirePaymentsAdmin>>['_id']
): Promise<WriteResult> {
  const selection = await ctx.db
    .query('payment_providerSelection')
    .withIndex('by_key', (q) => q.eq('key', 'active'))
    .unique();
  const revision = (selection?.revision ?? 0) + 1;
  if (selection) {
    await ctx.db.patch('payment_providerSelection', selection._id, {
      activeProvider: provider,
      revision,
      configuredBy: userId,
      configuredAt: Date.now(),
    });
    return {
      success: true,
      message: 'Active provider changed.',
      revision: `${selection._id}:${revision}`,
    };
  }
  const id = await ctx.db.insert('payment_providerSelection', {
    key: 'active',
    activeProvider: provider,
    revision,
    configuredBy: userId,
    configuredAt: Date.now(),
  });
  return { success: true, message: 'Active provider changed.', revision: `${id}:${revision}` };
}

export const getSelection = query({
  args: { ...SessionIdArg },
  handler: async (ctx, args): Promise<AdminProviderSelection> => {
    await requirePaymentsAdmin(ctx, args);
    const [selection, polar, stripe] = await Promise.all([
      readProviderSelection(ctx),
      stateFor(ctx, 'polar'),
      stateFor(ctx, 'stripe'),
    ]);
    return {
      activeProvider: selection.activeProvider,
      selectionRevision: selection.revision,
      providers: { polar, stripe },
    };
  },
});

export const setActiveProvider = mutation({
  args: {
    ...SessionIdArg,
    provider: v.union(v.literal('polar'), v.literal('stripe')),
    expectedSelectionRevision: v.union(v.string(), v.null()),
    expectedActiveProvider: v.union(v.literal('polar'), v.literal('stripe'), v.null()),
    expectedTargetRevision: v.union(v.string(), v.null()),
    confirmed: v.boolean(),
  },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    requireConfirmedSelection(args.confirmed);
    const current = await readProviderSelection(ctx);
    requireCurrentSelection(args.expectedActiveProvider, args.expectedSelectionRevision, current);
    await requireSelectableProvider(ctx, {
      provider: args.provider,
      expectedRevision: args.expectedTargetRevision,
    });
    if (current.activeProvider === args.provider)
      return {
        success: true,
        message: 'Active provider is unchanged.',
        revision: current.revision,
      };
    return writeActiveProvider(ctx, args.provider, user._id);
  },
});
