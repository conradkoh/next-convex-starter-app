import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { appError } from '../../../modules/errors/appError';
import { paymentAdapter } from '../../../modules/payments/adapter';
import {
  getWebhookUrl,
  requirePaymentsAdmin,
  resetProviderConfig,
  saveProviderConfig,
  toggleProviderEnabled,
} from '../../../modules/payments/adminConfig';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import {
  configFormFields,
  getPolarConfig,
  normalizeConfig,
  normalizeScope,
  requireConfigRevision,
  sameScopeSecrets,
} from '../../../modules/payments/config';
import type { NormalizedConfig, PaymentEnvironment } from '../../../modules/payments/config';
import type { TestResult } from '../../../modules/payments/polar';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import { action, internalQuery, mutation, query } from '../../_generated/server';

export type AdminPaymentConfig = {
  provider: 'polar';
  enabled: boolean;
  environment: PaymentEnvironment;
  organizationId: string;
  appOrigin: string;
  productIds: NormalizedConfig['productIds'];
  hasAccessToken: boolean;
  hasWebhookSecret: boolean;
  configuredBy: Id<'users'>;
  configuredAt: number;
  revision: string;
};
export type { WriteResult };

function toAdminConfig(
  row: NonNullable<Awaited<ReturnType<typeof getPolarConfig>>>
): AdminPaymentConfig {
  return {
    provider: 'polar',
    enabled: row.enabled,
    environment: row.environment,
    organizationId: row.organizationId,
    appOrigin: row.appOrigin,
    productIds: row.productIds,
    hasAccessToken: row.accessToken.length > 0,
    hasWebhookSecret: row.webhookSecret.length > 0,
    configuredBy: row.configuredBy,
    configuredAt: row.configuredAt,
    revision: `${row._id}:${row.revision}`,
  };
}

export const getConfig = query({
  args: { ...SessionIdArg },
  handler: async (
    ctx,
    args
  ): Promise<{ config: AdminPaymentConfig | null; webhookUrl: string | null }> => {
    await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    return { config: row ? toAdminConfig(row) : null, webhookUrl: getWebhookUrl('polar') };
  },
});

export const updateConfig = mutation({
  args: { ...SessionIdArg, ...configFormFields, expectedRevision: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    requireConfigRevision(row, args.expectedRevision);
    const { config, issues } = normalizeConfig(args, sameScopeSecrets(row, normalizeScope(args)));
    if (!config) {
      const first = issues[0];
      if (!first) throw new Error('normalizeConfig returned no issue for an invalid configuration');
      throw appError('INVALID_INPUT', first.message, { field: first.field });
    }
    const changedScope =
      row &&
      (row.organizationId !== config.organizationId || row.environment !== config.environment)
        ? row.organizationId !== config.organizationId
          ? 'organizationId'
          : 'environment'
        : undefined;
    return saveProviderConfig(ctx, 'polar', user._id, row, config, changedScope);
  },
});

export const toggleEnabled = mutation({
  args: { ...SessionIdArg, enabled: v.boolean(), expectedRevision: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    requireConfigRevision(row, args.expectedRevision);
    return toggleProviderEnabled(ctx, 'polar', row, args.enabled, user._id);
  },
});

export const testConfig = action({
  args: { ...SessionIdArg, ...configFormFields },
  handler: async (ctx, args): Promise<TestResult> => {
    const { sessionId, ...form } = args;
    const saved = await ctx.runQuery(internal.system.payments.polar.getTestContext, {
      sessionId,
      environment: form.environment,
      organizationId: form.organizationId,
    });
    const { config, issues } = normalizeConfig(form, saved);
    if (!config)
      return {
        success: false,
        message: 'Polar settings are incomplete or invalid.',
        details: { issues: issues.map((issue) => `${issue.field}: ${issue.message}`) },
      };
    return paymentAdapter('polar').test(config);
  },
});

export const resetConfig = mutation({
  args: { ...SessionIdArg, expectedRevision: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    return resetProviderConfig(ctx, 'polar', args.expectedRevision, user._id);
  },
});

export const getTestContext = internalQuery({
  args: {
    ...SessionIdArg,
    environment: v.optional(v.string()),
    organizationId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ accessToken: string; webhookSecret: string } | null> => {
    await requirePaymentsAdmin(ctx, args);
    const scope = normalizeScope(args);
    return sameScopeSecrets(await getPolarConfig(ctx), scope);
  },
});
