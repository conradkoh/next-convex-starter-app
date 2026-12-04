import { v } from 'convex/values';
import { SessionIdArg, type SessionId } from 'convex-helpers/server/sessions';

import { requireSystemAdminAccess } from '../../../application/auth';
import { getAuthUser } from '../../../modules/auth/session';
import { appError } from '../../../modules/errors/appError';
import {
  configFormFields,
  configRevision,
  PAYMENT_PLAN_KEYS,
  getPolarConfig,
  revisionToken,
  normalizeConfig,
  normalizeScope,
  normalizeStoredConfig,
  requireConfigRevision,
  requirePaymentsSetupEnabled,
  sameScopeSecrets,
  type ConfigIssue,
  type NormalizedConfig,
  type PaymentEnvironment,
} from '../../../modules/payments/config';
import { testPolarConfig, type TestResult } from '../../../modules/payments/polar';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import { action, internalQuery, mutation, query } from '../../_generated/server';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

/**
 * Polar payment setup for system administrators.
 *
 * Every function checks, in order: session, system administrator permission, then the
 * deployment kill switch. The public Test action gets saved secrets through an internal query,
 * so the browser never receives a secret value.
 */

/** Browser-safe configuration. Secret values are replaced by presence flags. */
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

/** Result of a write. `revision` is null after a reset. */
export type WriteResult = { success: true; message: string; revision: string | null };

/** Requires a system administrator, then the setup-enabled deployment. Returns the user. */
async function requirePaymentsAdmin(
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

/** Returns the public webhook URL from the platform site URL, or null when the site URL is absent. */
function getWebhookUrl(): string | null {
  const base = process.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, '');
  return base ? `${base}/webhooks/polar` : null;
}

function toAdminConfig(row: Doc<'payment_providerConfigs'>): AdminPaymentConfig {
  return {
    provider: row.provider,
    enabled: row.enabled,
    environment: row.environment,
    organizationId: row.organizationId,
    appOrigin: row.appOrigin,
    productIds: {
      basic: row.productIds.basic,
      pro: row.productIds.pro,
      business: row.productIds.business,
    },
    hasAccessToken: row.accessToken.length > 0,
    hasWebhookSecret: row.webhookSecret.length > 0,
    configuredBy: row.configuredBy,
    configuredAt: row.configuredAt,
    revision: revisionToken(row),
  };
}

/** Maps the first normalization issue to `INVALID_INPUT`, naming only its field. */
function invalidConfigError(issues: ConfigIssue[]) {
  const first = issues[0];
  if (!first) {
    throw new Error('normalizeConfig returned no issue for an invalid configuration');
  }
  return appError('INVALID_INPUT', first.message, { field: first.field });
}

/** Scalar fields compared by an identical save. Both secrets are included. */
const SCALAR_CONFIG_FIELDS = [
  'environment',
  'organizationId',
  'appOrigin',
  'accessToken',
  'webhookSecret',
] as const;

/** Compares every normalized field, including both secrets and all product IDs. */
function isSameStoredConfig(
  row: Doc<'payment_providerConfigs'>,
  config: NormalizedConfig
): boolean {
  return (
    SCALAR_CONFIG_FIELDS.every((field) => row[field] === config[field]) &&
    PAYMENT_PLAN_KEYS.every((key) => row.productIds[key] === config.productIds[key])
  );
}

/** Reads the saved configuration and its webhook URL. Shows presence flags, never secret values. */
export const getConfig = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (
    ctx,
    args
  ): Promise<{ config: AdminPaymentConfig | null; webhookUrl: string | null }> => {
    await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    return {
      config: row ? toAdminConfig(row) : null,
      webhookUrl: getWebhookUrl(),
    };
  },
});

/** Returns the saved row when it is a complete configuration. Otherwise throws `INVALID_INPUT`. */
function requireCompleteStoredConfig(
  row: Doc<'payment_providerConfigs'> | null
): Doc<'payment_providerConfigs'> {
  if (!row || !normalizeStoredConfig(row)) {
    throw appError(
      'INVALID_INPUT',
      'Save a complete payment configuration before changing availability.',
      { reason: 'configuration_incomplete' }
    );
  }
  return row;
}

/** Changes only the availability flag, the revision, and the audit fields. */
async function setEnabled(
  ctx: MutationCtx,
  row: Doc<'payment_providerConfigs'>,
  enabled: boolean,
  configuredBy: Id<'users'>
): Promise<WriteResult> {
  const revision = row.revision + 1;
  await ctx.db.patch('payment_providerConfigs', row._id, {
    enabled,
    revision,
    configuredBy,
    configuredAt: Date.now(),
  });
  return {
    success: true,
    message: enabled ? 'Payments enabled.' : 'Payments disabled.',
    revision: configRevision({ _id: row._id, revision }),
  };
}

/** Creates the singleton in a disabled state. Convex retries keep the first insert unique. */
async function insertInitialConfig(
  ctx: MutationCtx,
  configuredBy: Id<'users'>,
  config: NormalizedConfig
): Promise<WriteResult> {
  const id = await ctx.db.insert('payment_providerConfigs', {
    provider: 'polar',
    ...config,
    enabled: false,
    configuredBy,
    configuredAt: Date.now(),
    revision: 1,
  });
  return {
    success: true,
    message: 'Payment settings saved.',
    revision: configRevision({ _id: id, revision: 1 }),
  };
}

/** Writes changed normalized fields, advances the revision, and refreshes the audit fields. */
async function patchChangedConfig(
  ctx: MutationCtx,
  row: Doc<'payment_providerConfigs'>,
  config: NormalizedConfig,
  configuredBy: Id<'users'>
): Promise<WriteResult> {
  const revision = row.revision + 1;
  await ctx.db.patch('payment_providerConfigs', row._id, {
    ...config,
    revision,
    configuredBy,
    configuredAt: Date.now(),
  });
  return {
    success: true,
    message: 'Payment settings saved.',
    revision: configRevision({ _id: row._id, revision }),
  };
}

/**
 * Saves the complete form. Blank secrets keep the saved secret for the same scope.
 * An identical save writes nothing. An initial save creates a disabled configuration.
 */
export const updateConfig = mutation({
  args: {
    ...SessionIdArg,
    ...configFormFields,
    expectedRevision: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    requireConfigRevision(row, args.expectedRevision);

    const { config, issues } = normalizeConfig(args, sameScopeSecrets(row, normalizeScope(args)));
    if (!config) throw invalidConfigError(issues);

    if (!row) return insertInitialConfig(ctx, user._id, config);
    if (isSameStoredConfig(row, config)) {
      return {
        success: true,
        message: 'Payment settings are unchanged.',
        revision: configRevision(row),
      };
    }
    return patchChangedConfig(ctx, row, config, user._id);
  },
});

/**
 * Sets availability on a saved, complete configuration. Changes only the flag and audit fields.
 */
export const toggleEnabled = mutation({
  args: {
    ...SessionIdArg,
    enabled: v.boolean(),
    expectedRevision: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<WriteResult> => {
    const user = await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    requireConfigRevision(row, args.expectedRevision);
    const complete = requireCompleteStoredConfig(row);

    if (complete.enabled === args.enabled) {
      return {
        success: true,
        message: args.enabled ? 'Payments are already enabled.' : 'Payments are already disabled.',
        revision: configRevision(complete),
      };
    }
    return setEnabled(ctx, complete, args.enabled, user._id);
  },
});

/**
 * Tests the proposed form with read-only Polar requests.
 * Blank secrets fall back to the saved secrets for the same scope.
 * Local format problems return before any network request.
 */
export const testConfig = action({
  args: {
    ...SessionIdArg,
    ...configFormFields,
  },
  handler: async (ctx, args): Promise<TestResult> => {
    const { sessionId, ...form } = args;
    const saved = await ctx.runQuery(internal.system.payments.polar.getTestContext, {
      sessionId,
      environment: form.environment,
      organizationId: form.organizationId,
    });

    const { config, issues } = normalizeConfig(form, saved);
    if (!config) {
      return {
        success: false,
        message: 'Polar settings are incomplete or invalid.',
        details: { issues: issues.map((issue) => `${issue.field}: ${issue.message}`) },
      };
    }
    return testPolarConfig(config);
  },
});

/**
 * Deletes the saved configuration. Subscriptions and receipts stay in place.
 * A null expected revision succeeds only when no row exists.
 */
export const resetConfig = mutation({
  args: {
    ...SessionIdArg,
    expectedRevision: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<WriteResult> => {
    await requirePaymentsAdmin(ctx, args);
    const row = await getPolarConfig(ctx);
    requireConfigRevision(row, args.expectedRevision);
    if (row) {
      await ctx.db.delete('payment_providerConfigs', row._id);
    }
    return {
      success: true,
      message: 'Payment settings have been reset.',
      revision: null,
    };
  },
});

/**
 * Returns saved secrets for the Test action when the requested scope matches the saved row.
 * Internal only. The result never reaches the browser.
 */
export const getTestContext = internalQuery({
  args: {
    ...SessionIdArg,
    environment: v.optional(v.string()),
    organizationId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ accessToken: string; webhookSecret: string } | null> => {
    await requirePaymentsAdmin(ctx, args);
    const scope = normalizeScope(args);
    const row = await getPolarConfig(ctx);
    return sameScopeSecrets(row, scope);
  },
});
