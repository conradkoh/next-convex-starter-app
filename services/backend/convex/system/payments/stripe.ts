import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { resetProviderForAdmin, saveProviderSettings, updateProviderEnabled } from './admin';
import { invalidProviderTest } from './shared';
import type { PaymentPlanKey } from '../../../config/paymentPlans';
import { paymentAdapter } from '../../../modules/payments/adapter';
import { getWebhookUrl, requirePaymentsAdmin } from '../../../modules/payments/adminConfig';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import type { PaymentEnvironment } from '../../../modules/payments/config';
import {
  getProviderConfig,
  normalizeStripeConfig,
  stripeConfigFormFields,
} from '../../../modules/payments/config';
import type { TestResult } from '../../../modules/payments/polar';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import { action, internalQuery, mutation, query } from '../../_generated/server';

export type AdminStripeConfig = {
  provider: 'stripe';
  enabled: boolean;
  accountId: string;
  environment: PaymentEnvironment;
  priceIds: Record<PaymentPlanKey, string>;
  appOrigin: string;
  hasSecretKey: boolean;
  hasWebhookSecret: boolean;
  configuredBy: Id<'users'>;
  configuredAt: number;
  revision: string;
};
export type { WriteResult };

export const getConfig = query({
  args: { ...SessionIdArg },
  handler: async (
    ctx,
    args
  ): Promise<{ config: AdminStripeConfig | null; webhookUrl: string | null }> => {
    await requirePaymentsAdmin(ctx, args);
    const row = await getProviderConfig(ctx, 'stripe');
    return {
      config: row
        ? {
            provider: 'stripe',
            enabled: row.enabled,
            accountId: row.organizationId,
            environment: row.environment,
            priceIds: row.productIds,
            appOrigin: row.appOrigin,
            hasSecretKey: row.accessToken.length > 0,
            hasWebhookSecret: row.webhookSecret.length > 0,
            configuredBy: row.configuredBy,
            configuredAt: row.configuredAt,
            revision: `${row._id}:${row.revision}`,
          }
        : null,
      webhookUrl: getWebhookUrl('stripe'),
    };
  },
});

export const updateConfig = mutation({
  args: {
    ...SessionIdArg,
    ...stripeConfigFormFields,
    expectedRevision: v.union(v.string(), v.null()),
  },
  handler: (ctx, args): Promise<WriteResult> =>
    saveProviderSettings(ctx, args, {
      provider: 'stripe',
      organizationField: 'accountId',
      normalizer: 'normalizeStripeConfig',
      readConfig: (ctx) => getProviderConfig(ctx, 'stripe'),
      normalize: normalizeStripeConfig,
    }),
});

export const toggleEnabled = mutation({
  args: { ...SessionIdArg, enabled: v.boolean(), expectedRevision: v.union(v.string(), v.null()) },
  handler: (ctx, args): Promise<WriteResult> =>
    updateProviderEnabled(ctx, args, 'stripe', (ctx) => getProviderConfig(ctx, 'stripe')),
});

export const resetConfig = mutation({
  args: { ...SessionIdArg, expectedRevision: v.union(v.string(), v.null()) },
  handler: (ctx, args): Promise<WriteResult> => resetProviderForAdmin(ctx, args, 'stripe'),
});

export const getTestContext = internalQuery({
  args: { ...SessionIdArg, accountId: v.optional(v.string()) },
  handler: async (
    ctx,
    args
  ): Promise<{
    accountId: string;
    environment: PaymentEnvironment;
    accessToken: string;
    webhookSecret: string;
  } | null> => {
    await requirePaymentsAdmin(ctx, args);
    const row = await getProviderConfig(ctx, 'stripe');
    return row && args.accountId?.trim() === row.organizationId
      ? {
          accountId: row.organizationId,
          environment: row.environment,
          accessToken: row.accessToken,
          webhookSecret: row.webhookSecret,
        }
      : null;
  },
});

export const testConfig = action({
  args: { ...SessionIdArg, ...stripeConfigFormFields },
  handler: async (ctx, args): Promise<TestResult> => {
    const { sessionId, ...form } = args;
    const saved = await ctx.runQuery(internal.system.payments.stripe.getTestContext, {
      sessionId,
      accountId: form.accountId,
    });
    const { config, issues } = normalizeStripeConfig(
      form,
      saved
        ? {
            provider: 'stripe',
            organizationId: saved.accountId,
            environment: saved.environment,
            accessToken: saved.accessToken,
            webhookSecret: saved.webhookSecret,
          }
        : null
    );
    if (!config) return invalidProviderTest('Stripe', issues);
    return paymentAdapter('stripe').test(config);
  },
});
