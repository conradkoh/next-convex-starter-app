import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { throwProviderConfigIssue, writeProviderEnabled, writeProviderReset } from './admin';
import { changedProviderScope, invalidProviderTest } from './shared';
import type { PaymentPlanKey } from '../../../config/paymentPlans';
import { paymentAdapter } from '../../../modules/payments/adapter';
import {
  getWebhookUrl,
  requirePaymentsAdmin,
  saveProviderConfig,
} from '../../../modules/payments/adminConfig';
import type { WriteResult } from '../../../modules/payments/adminConfig';
import type { PaymentEnvironment } from '../../../modules/payments/config';
import {
  getProviderConfig,
  normalizeStripeConfig,
  requireConfigRevision,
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
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    const row = await getProviderConfig(ctx, 'stripe');
    requireConfigRevision(row, args.expectedRevision);
    const { config, issues } = normalizeStripeConfig(args, row);
    if (!config) throwProviderConfigIssue(issues, 'normalizeStripeConfig');
    const changedScope = changedProviderScope(row, config, 'accountId');
    return saveProviderConfig(ctx, 'stripe', user._id, row, config, changedScope);
  },
});

export const toggleEnabled = mutation({
  args: { ...SessionIdArg, enabled: v.boolean(), expectedRevision: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    const row = await getProviderConfig(ctx, 'stripe');
    return writeProviderEnabled(ctx, 'stripe', row, args, user._id);
  },
});

export const resetConfig = mutation({
  args: { ...SessionIdArg, expectedRevision: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    return writeProviderReset(ctx, 'stripe', args.expectedRevision, user._id);
  },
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
