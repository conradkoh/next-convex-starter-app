import type { PaymentProvider } from '../../../config/paymentProviders';
import { appError } from '../../../modules/errors/appError';
import { resetProviderConfig, toggleProviderEnabled } from '../../../modules/payments/adminConfig';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import { requireConfigRevision } from '../../../modules/payments/config';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';

/** Raise the first safe validation issue, and reject an invalid empty issue list. */
export function throwProviderConfigIssue(
  issues: readonly { field: string; message: string }[],
  normalizer: 'normalizeConfig' | 'normalizeStripeConfig'
): never {
  const first = issues[0];
  if (!first) throw new Error(`${normalizer} returned no issue for an invalid configuration`);
  throw appError('INVALID_INPUT', first.message, { field: first.field });
}

/** Save a provider enabled-state change after checking its revision. */
export async function writeProviderEnabled(
  ctx: MutationCtx,
  provider: PaymentProvider,
  row: Doc<'payment_providerConfigs'> | null,
  args: { expectedRevision: string | null; enabled: boolean },
  userId: Id<'users'>
): Promise<WriteResult> {
  requireConfigRevision(row, args.expectedRevision);
  return toggleProviderEnabled(ctx, provider, row, args.enabled, userId);
}

/** Reset one provider configuration. */
export function writeProviderReset(
  ctx: MutationCtx,
  provider: PaymentProvider,
  expectedRevision: string | null,
  userId: Id<'users'>
): Promise<WriteResult> {
  return resetProviderConfig(ctx, provider, expectedRevision, userId);
}
