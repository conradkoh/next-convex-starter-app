import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { resetProviderForAdmin, updateProviderEnabled } from './admin';
import type { PaymentProvider } from '../../../config/paymentProviders';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import type { Doc } from '../../_generated/dataModel';
import { mutation, type MutationCtx } from '../../_generated/server';

/** Return a provider test failure with the same public issue format. */
export function invalidProviderTest(
  provider: 'Polar' | 'Stripe',
  issues: readonly { field: string; message: string }[]
) {
  return {
    success: false as const,
    message: `${provider} settings are incomplete or invalid.`,
    details: { issues: issues.map((issue) => `${issue.field}: ${issue.message}`) },
  };
}

/** Build the stable admin mutation for one provider's enabled state. */
export function makeToggleEnabled(
  provider: PaymentProvider,
  readConfig: (ctx: MutationCtx) => Promise<Doc<'payment_providerConfigs'> | null>
) {
  return mutation({
    args: {
      ...SessionIdArg,
      enabled: v.boolean(),
      expectedRevision: v.union(v.string(), v.null()),
    },
    handler: (ctx, args): Promise<WriteResult> =>
      updateProviderEnabled(ctx, args, provider, readConfig),
  });
}

/** Build the stable admin mutation that resets one provider's configuration. */
export function makeResetConfig(provider: PaymentProvider) {
  return mutation({
    args: { ...SessionIdArg, expectedRevision: v.union(v.string(), v.null()) },
    handler: (ctx, args): Promise<WriteResult> => resetProviderForAdmin(ctx, args, provider),
  });
}
