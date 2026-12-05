import type { SessionId } from 'convex-helpers/server/sessions';

import type { NormalizedConfig } from './config';
import {
  configRevision,
  normalizeStoredConfigFor,
  requireConfigRevision,
  requirePaymentsSetupEnabled,
} from './config';
import { requireSystemAdminAccess } from '../../application/auth';
import type { PaymentProvider } from '../../config/paymentProviders';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { getAuthUser } from '../auth/session';
import { appError } from '../errors/appError';

export type WriteResult = { success: true; message: string; revision: string | null };

export async function requirePaymentsAdmin(
  ctx: QueryCtx | MutationCtx,
  args: { sessionId: SessionId }
): Promise<Doc<'users'>> {
  const user = await getAuthUser(ctx, args);
  requireSystemAdminAccess(user, {
    unauthorizedMessage: 'You must be logged in to manage payments',
  });
  requirePaymentsSetupEnabled();
  return user;
}

export function getWebhookUrl(provider: PaymentProvider): string | null {
  const base = process.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, '');
  return base ? `${base}/webhooks/${provider}` : null;
}

const SCALAR_CONFIG_FIELDS = [
  'environment',
  'organizationId',
  'appOrigin',
  'accessToken',
  'webhookSecret',
] as const;

function sameConfig(row: Doc<'payment_providerConfigs'>, config: NormalizedConfig): boolean {
  return (
    SCALAR_CONFIG_FIELDS.every((field) => row[field] === config[field]) &&
    row.productIds.basic === config.productIds.basic &&
    row.productIds.pro === config.productIds.pro &&
    row.productIds.business === config.productIds.business
  );
}

export async function saveProviderConfig(
  ctx: MutationCtx,
  provider: PaymentProvider,
  user: Id<'users'>,
  row: Doc<'payment_providerConfigs'> | null,
  config: NormalizedConfig,
  scopeChangeField?: string
): Promise<WriteResult> {
  if (row?.enabled && scopeChangeField) {
    throw appError(
      'INVALID_INPUT',
      `Disable payments before changing the ${scopeChangeField}; then save again.`,
      { field: scopeChangeField }
    );
  }
  if (!row) {
    const id = await ctx.db.insert('payment_providerConfigs', {
      provider,
      ...config,
      enabled: false,
      configuredBy: user,
      configuredAt: Date.now(),
      revision: 1,
    });
    return { success: true, message: 'Payment settings saved.', revision: `${id}:1` };
  }
  if (sameConfig(row, config))
    return {
      success: true,
      message: 'Payment settings are unchanged.',
      revision: configRevision(row),
    };
  const revision = row.revision + 1;
  await ctx.db.patch('payment_providerConfigs', row._id, {
    ...config,
    revision,
    configuredBy: user,
    configuredAt: Date.now(),
  });
  return {
    success: true,
    message: 'Payment settings saved.',
    revision: configRevision({ _id: row._id, revision }),
  };
}

export async function toggleProviderEnabled(
  ctx: MutationCtx,
  provider: PaymentProvider,
  row: Doc<'payment_providerConfigs'> | null,
  enabled: boolean,
  actor: Id<'users'>
): Promise<WriteResult> {
  if (!row || row.provider !== provider || !normalizeStoredConfigFor(row)) {
    throw appError(
      'INVALID_INPUT',
      'Save a complete payment configuration before changing availability.',
      { reason: 'configuration_incomplete' }
    );
  }
  if (row.enabled === enabled)
    return {
      success: true,
      message: enabled ? 'Payments are already enabled.' : 'Payments are already disabled.',
      revision: configRevision(row),
    };
  const revision = row.revision + 1;
  await ctx.db.patch('payment_providerConfigs', row._id, {
    enabled,
    revision,
    configuredBy: actor,
    configuredAt: Date.now(),
  });
  return {
    success: true,
    message: enabled ? 'Payments enabled.' : 'Payments disabled.',
    revision: configRevision({ _id: row._id, revision }),
  };
}

export async function resetProviderConfig(
  ctx: MutationCtx,
  provider: PaymentProvider,
  expectedRevision: string | null,
  actor: Id<'users'>
): Promise<WriteResult> {
  const row = await ctx.db
    .query('payment_providerConfigs')
    .withIndex('by_provider', (q) => q.eq('provider', provider))
    .unique();
  requireConfigRevision(row, expectedRevision);
  if (row) {
    if (provider === 'polar' && normalizeStoredConfigFor(row)) {
      const selection = await ctx.db
        .query('payment_providerSelection')
        .withIndex('by_key', (q) => q.eq('key', 'active'))
        .unique();
      if (!selection)
        await ctx.db.insert('payment_providerSelection', {
          key: 'active',
          activeProvider: 'polar',
          revision: 1,
          configuredBy: actor,
          configuredAt: Date.now(),
        });
    }
    await ctx.db.delete('payment_providerConfigs', row._id);
  }
  return { success: true, message: 'Payment settings have been reset.', revision: null };
}
