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
import { mutation, query } from '../../_generated/server';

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
          .withIndex('by_scope_subscription', (q) =>
            q
              .eq('provider', provider)
              .eq('environment', row.environment)
              .eq('organizationId', row.organizationId)
          )
          .filter((q) => q.gt(q.field('priority'), 0))
          .first()
      )
    : false;
  return { readiness, configRevision: configRevision(row), hasNonterminalSubscriptions };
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
    if (!args.confirmed)
      throw appError('INVALID_INPUT', 'Confirm the active payment provider change.', {
        field: 'activeProvider',
      });
    const current = await readProviderSelection(ctx);
    if (
      args.expectedActiveProvider !== current.activeProvider ||
      args.expectedSelectionRevision !== current.revision
    ) {
      throw appError('CONFLICT', 'Payment provider selection changed. Reload and try again.');
    }
    const target = await getProviderConfig(ctx, args.provider);
    requireConfigRevision(target, args.expectedTargetRevision);
    if (!target || !target.enabled || !normalizeStoredConfigFor(target)) {
      throw appError(
        'INVALID_INPUT',
        `Save and enable a complete ${args.provider === 'polar' ? 'Polar' : 'Stripe'} configuration before selecting it.`,
        { field: 'activeProvider' }
      );
    }
    if (current.activeProvider === args.provider)
      return {
        success: true,
        message: 'Active provider is unchanged.',
        revision: current.revision,
      };
    const selection = await ctx.db
      .query('payment_providerSelection')
      .withIndex('by_key', (q) => q.eq('key', 'active'))
      .unique();
    if (selection) {
      const revision = selection.revision + 1;
      await ctx.db.patch('payment_providerSelection', selection._id, {
        activeProvider: args.provider,
        revision,
        configuredBy: user._id,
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
      activeProvider: args.provider,
      revision: 1,
      configuredBy: user._id,
      configuredAt: Date.now(),
    });
    return { success: true, message: 'Active provider changed.', revision: `${id}:1` };
  },
});
