import type { Infer } from 'convex/values';
import type { SessionIdArg } from 'convex-helpers/server/sessions';

import type { PaymentProvider } from '../../../config/paymentProviders';
import { appError } from '../../../modules/errors/appError';
import {
  requirePaymentsAdmin,
  resetProviderConfig,
  saveProviderConfig,
  toggleProviderEnabled,
} from '../../../modules/payments/adminConfig';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import { requireConfigRevision } from '../../../modules/payments/config';
import type { NormalizedConfig, PaymentEnvironment } from '../../../modules/payments/config';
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

function changedProviderScope(
  previous: {
    organizationId: string;
    environment: PaymentEnvironment;
  } | null,
  next: {
    organizationId: string;
    environment: PaymentEnvironment;
  },
  organizationField: 'organizationId' | 'accountId'
): 'organizationId' | 'accountId' | 'environment' | undefined {
  if (!previous) return undefined;
  if (previous.organizationId !== next.organizationId) return organizationField;
  if (previous.environment !== next.environment) return 'environment';
  return undefined;
}

/** Normalize and save one provider form after checking its revision. */
export async function saveProviderSettings<
  T extends { sessionId: Infer<typeof SessionIdArg.sessionId>; expectedRevision: string | null },
>(
  ctx: MutationCtx,
  args: T,
  input: {
    provider: PaymentProvider;
    organizationField: 'organizationId' | 'accountId';
    normalizer: 'normalizeConfig' | 'normalizeStripeConfig';
    readConfig: (ctx: MutationCtx) => Promise<Doc<'payment_providerConfigs'> | null>;
    normalize: (
      args: T,
      row: Doc<'payment_providerConfigs'> | null
    ) => { config: NormalizedConfig | null; issues: readonly { field: string; message: string }[] };
  }
): Promise<WriteResult> {
  const user = await requirePaymentsAdmin(ctx, args);
  const row = await input.readConfig(ctx);
  requireConfigRevision(row, args.expectedRevision);
  const { config, issues } = input.normalize(args, row);
  if (!config) throwProviderConfigIssue(issues, input.normalizer);
  const changedScope = changedProviderScope(row, config, input.organizationField);
  return saveProviderConfig(ctx, input.provider, user._id, row, config, changedScope);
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

/** Check administrator access, then write one provider's enabled state. */
export async function updateProviderEnabled(
  ctx: MutationCtx,
  args: {
    sessionId: Infer<typeof SessionIdArg.sessionId>;
    expectedRevision: string | null;
    enabled: boolean;
  },
  provider: PaymentProvider,
  readConfig: (ctx: MutationCtx) => Promise<Doc<'payment_providerConfigs'> | null>
): Promise<WriteResult> {
  const user = await requirePaymentsAdmin(ctx, args);
  const row = await readConfig(ctx);
  return writeProviderEnabled(ctx, provider, row, args, user._id);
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

/** Check administrator access, then reset one provider configuration. */
export async function resetProviderForAdmin(
  ctx: MutationCtx,
  args: { sessionId: Infer<typeof SessionIdArg.sessionId>; expectedRevision: string | null },
  provider: PaymentProvider
): Promise<WriteResult> {
  const user = await requirePaymentsAdmin(ctx, args);
  return writeProviderReset(ctx, provider, args.expectedRevision, user._id);
}
