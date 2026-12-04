/**
 * Polar payment configuration rules.
 *
 * Owns the shared validators, the saved singleton, configuration normalization,
 * revision tokens, and the deployment-aware availability read.
 * Callers import these rules instead of repeating them.
 */
import { v, type Infer, type ObjectType } from 'convex/values';

import { featureFlags } from '../../config/featureFlags';
import { PAYMENT_PLANS, type PaymentPlanKey } from '../../config/paymentPlans';
import { stripeEnvironmentFromKey, type PaymentProvider } from '../../config/paymentProviders';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { appError } from '../errors/appError';

// ─── Validators ──────────────────────────────────────────────────────────────

/** Scope fields shared by every payment table. Each scope is isolated from the others. */
export const paymentScopeFields = {
  provider: v.union(v.literal('polar'), v.literal('stripe')),
  environment: v.union(v.literal('sandbox'), v.literal('production')),
  organizationId: v.string(),
};

/** Stable plan key. Must match the keys of `PAYMENT_PLANS`. */
export const paymentPlanKey = v.union(v.literal('basic'), v.literal('pro'), v.literal('business'));

/** Provider status values, stored unchanged from Polar. */
export const polarStatus = v.union(
  v.literal('incomplete'),
  v.literal('incomplete_expired'),
  v.literal('trialing'),
  v.literal('active'),
  v.literal('past_due'),
  v.literal('canceled'),
  v.literal('unpaid'),
  v.literal('paused'),
  v.literal('trial_ended')
);
export const paymentProviderStatus = polarStatus;

/** Normalized app status for a subscription. */
export const subscriptionStatus = v.union(
  v.literal('active'),
  v.literal('trialing'),
  v.literal('past_due'),
  v.literal('canceled'),
  v.literal('expired'),
  v.literal('incomplete')
);

/** Polar product ID per plan key. */
export const paymentProductIds = v.object({
  basic: v.string(),
  pro: v.string(),
  business: v.string(),
});

/** Admin form fields. Every field is optional because drafts can be partial. */
export const configFormFields = {
  environment: v.optional(v.string()),
  organizationId: v.optional(v.string()),
  appOrigin: v.optional(v.string()),
  accessToken: v.optional(v.string()),
  webhookSecret: v.optional(v.string()),
  productIds: v.optional(
    v.object({
      basic: v.optional(v.string()),
      pro: v.optional(v.string()),
      business: v.optional(v.string()),
    })
  ),
};

export const stripeConfigFormFields = {
  appOrigin: v.optional(v.string()),
  accountId: v.optional(v.string()),
  secretKey: v.optional(v.string()),
  webhookSecret: v.optional(v.string()),
  priceIds: v.optional(
    v.object({
      basic: v.optional(v.string()),
      pro: v.optional(v.string()),
      business: v.optional(v.string()),
    })
  ),
};

// ─── Types ───────────────────────────────────────────────────────────────────

export type PaymentEnvironment = Infer<typeof paymentScopeFields.environment>;
export type ConfigForm = ObjectType<typeof configFormFields>;

/** Provider, environment, and organization that isolate payment records. */
export type PaymentScope = {
  provider: PaymentProvider;
  environment: PaymentEnvironment;
  organizationId: string;
};

/** Complete, validated configuration. Built only by `normalizeConfig`. */
export type NormalizedConfig = {
  environment: PaymentEnvironment;
  organizationId: string;
  appOrigin: string;
  accessToken: string;
  webhookSecret: string;
  productIds: Record<PaymentPlanKey, string>;
};

/** Form field that an issue names. Product fields use the `productIds.<plan>` form. */
export type ConfigField =
  | 'environment'
  | 'organizationId'
  | 'appOrigin'
  | 'accessToken'
  | 'webhookSecret'
  | `productIds.${PaymentPlanKey}`;

/** One static validation message for one form field. */
export type ConfigIssue = { field: ConfigField; message: string };

/** Public availability detail. `killSwitchOn` is true only when the deployment flag locks payments. */
export type PaymentsDetails = {
  status: 'disabled' | 'unconfigured' | 'enabled';
  killSwitchOn: boolean;
};

export type ProviderReadiness = 'unconfigured' | 'disabled' | 'enabled';
export type ProviderDetails = Record<PaymentProvider, { status: ProviderReadiness }>;
export type PaymentsAvailability = {
  paymentsAvailable: boolean;
  paymentsDetails: PaymentsDetails;
} & { activeProvider?: PaymentProvider | null; providers?: ProviderDetails };

// ─── Catalog keys ────────────────────────────────────────────────────────────

/** Plan keys in catalog order. Validation and provider checks use this order. */
export const PAYMENT_PLAN_KEYS = Object.keys(PAYMENT_PLANS) as PaymentPlanKey[];

// ─── Scope helpers ───────────────────────────────────────────────────────────

/** Version 4 UUID with the RFC 4122 variant. Input must already be lowercase. */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** True when the value is a lowercase version 4 UUID. Provider identifiers use this form. */
export function isVersion4Uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value);
}

function normalizeUuid(raw: string | undefined): string | null {
  const value = raw?.trim().toLowerCase() ?? '';
  return UUID_V4.test(value) ? value : null;
}

function nonBlank(raw: string | undefined): string | null {
  const value = raw?.trim();
  return value ? value : null;
}

function normalizeEnvironment(raw: string | undefined): PaymentEnvironment | null {
  const value = raw?.trim();
  return value === 'sandbox' || value === 'production' ? value : null;
}

/**
 * Builds a scope from raw inputs. Returns null unless both the environment and the
 * organization ID are valid. Callers must not match saved rows against an invalid scope.
 */
export function normalizeScope(input: {
  environment?: string;
  organizationId?: string;
}): PaymentScope | null {
  const environment = normalizeEnvironment(input.environment);
  const organizationId = normalizeUuid(input.organizationId);
  if (!environment || !organizationId) return null;
  return { provider: 'polar', environment, organizationId };
}

function isSameScope(row: Doc<'payment_providerConfigs'>, scope: PaymentScope): boolean {
  return row.environment === scope.environment && row.organizationId === scope.organizationId;
}

/**
 * Returns saved secrets only when the row belongs to the same normalized scope.
 * A different scope never reuses a saved secret.
 */
export function sameScopeSecrets(
  row: Doc<'payment_providerConfigs'> | null,
  scope: PaymentScope | null
): Pick<NormalizedConfig, 'accessToken' | 'webhookSecret'> | null {
  if (!row || !scope || !isSameScope(row, scope)) return null;
  return { accessToken: row.accessToken, webhookSecret: row.webhookSecret };
}

// ─── Field validators ────────────────────────────────────────────────────────

/** Maximum length for the trimmed origin and each trimmed secret. */
const MAX_ORIGIN_LENGTH = 512;
const MAX_SECRET_LENGTH = 512;

/**
 * Raw origin delimiters. Captures the authority after `scheme://`, then one optional trailing slash.
 * Checked before URL parsing, because URL parsing removes empty delimiters and dot path segments.
 */
const RAW_ORIGIN = /^https?:\/\/([^/?#@\\\s\p{Cc}]+)\/?$/iu;
const LOCAL_SANDBOX_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Returns the canonical `url.origin`, or null when the raw form is unsafe.
 * HTTP is allowed only for sandbox local hosts. The raw host is matched, not the parsed host,
 * so shorthand, encoded, and expanded loopback aliases stay outside the allowlist.
 */
// fallow-ignore-next-line complexity
export function normalizeAppOrigin(
  raw: string | undefined,
  environment: PaymentEnvironment | null
): string | null {
  const value = raw?.trim() ?? '';
  if (!value || value.length > MAX_ORIGIN_LENGTH) return null;
  const authority = RAW_ORIGIN.exec(value)?.[1];
  if (!authority || authority.endsWith(':')) return null;

  try {
    const url = new URL(value);
    if (url.protocol === 'http:') {
      const host = authority.replace(/:\d+$/, '').toLowerCase();
      if (environment !== 'sandbox' || !LOCAL_SANDBOX_HOSTS.has(host)) return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/** Polar organization access tokens start with `polar_oat_` and end in URL-safe text. */
const ACCESS_TOKEN_PATTERN = /^polar_oat_[A-Za-z0-9._~-]+$/;

/** Standard Webhooks secret: `whsec_` plus base64 with optional padding. */
const WEBHOOK_PREFIX = 'whsec_';
const WEBHOOK_BASE64 = /^([A-Za-z0-9+/_-]+?)(={0,2})$/;
const MIN_WEBHOOK_SECRET_BYTES = 32;

/**
 * Decodes a Standard Webhooks secret into its signing key bytes. Accepts standard or URL-safe
 * base64, and checks padding before decoding. Returns null unless the key has at least 32 bytes.
 * The webhook receiver uses this same decoder, so both sides apply one alphabet and padding rule.
 */
// fallow-ignore-next-line complexity
export function decodeWebhookSecret(value: string): Uint8Array<ArrayBuffer> | null {
  if (!value.startsWith(WEBHOOK_PREFIX)) return null;
  const match = WEBHOOK_BASE64.exec(value.slice(WEBHOOK_PREFIX.length));
  if (!match) return null;
  const body = match[1] ?? '';
  const padding = match[2] ?? '';
  if (!body || body.length % 4 === 1) return null;
  if (padding && (body.length + padding.length) % 4 !== 0) return null;
  const standard = body.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  let decoded: string;
  try {
    decoded = atob(padded);
  } catch {
    return null;
  }
  if (decoded.length < MIN_WEBHOOK_SECRET_BYTES) return null;
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

/** Checks the Standard Webhooks secret. The decoded key must have at least 32 bytes. */
function isValidWebhookSecret(value: string): boolean {
  return decodeWebhookSecret(value) !== null;
}

/** Messages and checks for one secret field. */
type SecretRule = {
  field: 'accessToken' | 'webhookSecret';
  missing: string;
  tooLong: string;
  invalid: string;
  isValid: (value: string) => boolean;
};

const ACCESS_TOKEN_RULE: SecretRule = {
  field: 'accessToken',
  missing: 'Access token is required.',
  tooLong: 'Access token must be 512 characters or fewer.',
  invalid: 'Access token must start with polar_oat_ and contain URL-safe text.',
  isValid: (value) => ACCESS_TOKEN_PATTERN.test(value),
};

const WEBHOOK_SECRET_RULE: SecretRule = {
  field: 'webhookSecret',
  missing: 'Webhook secret is required.',
  tooLong: 'Webhook secret must be 512 characters or fewer.',
  invalid: 'Webhook secret must start with whsec_ and decode to at least 32 bytes.',
  isValid: isValidWebhookSecret,
};

/** Returns the static message for a chosen secret, or null when the secret is usable. */
function secretProblem(rule: SecretRule, value: string | null): string | null {
  if (!value) return rule.missing;
  if (value.length > MAX_SECRET_LENGTH) return rule.tooLong;
  return rule.isValid(value) ? null : rule.invalid;
}

/**
 * Resolves one secret. A nonblank submitted value wins over the fallback.
 * Records one issue when the chosen value is missing, too long, or malformed.
 */
function checkSecret(
  rule: SecretRule,
  submitted: string | undefined,
  fallback: string | undefined,
  issues: ConfigIssue[]
): string | null {
  const value = nonBlank(submitted) ?? fallback ?? null;
  const message = secretProblem(rule, value);
  if (message) {
    issues.push({ field: rule.field, message });
    return null;
  }
  return value;
}

/**
 * Checks the catalog product IDs in catalog order. A duplicate is reported on the later
 * field. Returns null when any product has an issue.
 */
// fallow-ignore-next-line complexity
function checkProductIds(
  submitted: ConfigForm['productIds'],
  issues: ConfigIssue[]
): Record<PaymentPlanKey, string> | null {
  const ids: Partial<Record<PaymentPlanKey, string>> = {};
  let complete = true;
  for (const key of PAYMENT_PLAN_KEYS) {
    const label = PAYMENT_PLANS[key].name;
    const field: ConfigField = `productIds.${key}`;
    const id = normalizeUuid(submitted?.[key]);
    const earlier = PAYMENT_PLAN_KEYS.find((other) => id !== null && ids[other] === id);
    if (!id) {
      issues.push({ field, message: `${label} product ID must be a version 4 UUID.` });
      complete = false;
    } else if (earlier) {
      issues.push({
        field,
        message: `${label} product ID must differ from ${PAYMENT_PLANS[earlier].name} product ID.`,
      });
      complete = false;
    } else {
      ids[key] = id;
    }
  }
  return complete && isCompleteProductIds(ids) ? ids : null;
}

function isCompleteProductIds(
  productIds: Partial<Record<PaymentPlanKey, string>>
): productIds is Record<PaymentPlanKey, string> {
  return PAYMENT_PLAN_KEYS.every((key) => productIds[key] !== undefined);
}

// ─── Normalization ───────────────────────────────────────────────────────────

/**
 * Validates and normalizes a complete configuration.
 *
 * Each nonblank submitted secret wins over the fallback. The fallback is the saved
 * secret for the same scope, or null. Validation order is environment, organization,
 * app origin, access token, webhook secret, then the catalog products.
 * Returns a configuration only when there are zero issues.
 */
// fallow-ignore-next-line complexity
export function normalizeConfig(
  input: ConfigForm,
  sameScopeSaved: Pick<NormalizedConfig, 'accessToken' | 'webhookSecret'> | null
): { config: NormalizedConfig | null; issues: ConfigIssue[] } {
  const issues: ConfigIssue[] = [];

  const environment = normalizeEnvironment(input.environment);
  if (!environment) {
    issues.push({ field: 'environment', message: 'Environment must be sandbox or production.' });
  }

  const organizationId = normalizeUuid(input.organizationId);
  if (!organizationId) {
    issues.push({ field: 'organizationId', message: 'Organization ID must be a version 4 UUID.' });
  }

  const appOrigin = normalizeAppOrigin(input.appOrigin, environment);
  if (!appOrigin) {
    issues.push({
      field: 'appOrigin',
      message: 'App origin must be an https origin, or a local sandbox http origin.',
    });
  }

  const accessToken = checkSecret(
    ACCESS_TOKEN_RULE,
    input.accessToken,
    sameScopeSaved?.accessToken,
    issues
  );
  const webhookSecret = checkSecret(
    WEBHOOK_SECRET_RULE,
    input.webhookSecret,
    sameScopeSaved?.webhookSecret,
    issues
  );
  const productIds = checkProductIds(input.productIds, issues);

  if (
    !environment ||
    !organizationId ||
    !appOrigin ||
    !accessToken ||
    !webhookSecret ||
    !productIds
  ) {
    return { config: null, issues };
  }
  return {
    config: { environment, organizationId, appOrigin, accessToken, webhookSecret, productIds },
    issues,
  };
}

export type StripeConfigIssue = {
  field: 'accountId' | 'secretKey' | 'webhookSecret' | 'appOrigin' | `priceIds.${PaymentPlanKey}`;
  message: string;
};

const STRIPE_ACCOUNT = /^acct_[A-Za-z0-9]+$/;
const STRIPE_WEBHOOK = /^whsec_[A-Za-z0-9._~-]{16,506}$/;
const STRIPE_PRICE = /^price_[A-Za-z0-9]+$/;

/** Validates Stripe fields in stable order and reuses only same-account saved credentials. */
// fallow-ignore-next-line complexity
export function normalizeStripeConfig(
  form: ObjectType<typeof stripeConfigFormFields>,
  saved: Pick<
    Doc<'payment_providerConfigs'>,
    'provider' | 'organizationId' | 'environment' | 'accessToken' | 'webhookSecret'
  > | null
): { config: NormalizedConfig | null; issues: StripeConfigIssue[] } {
  const issues: StripeConfigIssue[] = [];
  const accountId = form.accountId?.trim() ?? '';
  const savedAccountMatches = saved?.provider === 'stripe' && accountId === saved.organizationId;
  let accountValid = true;
  if (!accountId) {
    issues.push({ field: 'accountId', message: 'Stripe account ID is required.' });
    accountValid = false;
  } else if (accountId.length > 200 || !STRIPE_ACCOUNT.test(accountId)) {
    issues.push({
      field: 'accountId',
      message: 'Stripe account ID must start with acct_ and contain letters or numbers.',
    });
    accountValid = false;
  }

  const submittedKey = form.secretKey?.trim() ?? '';
  const chosenKey = submittedKey || (savedAccountMatches ? saved?.accessToken : '') || '';
  const environment = stripeEnvironmentFromKey(chosenKey);
  if (!chosenKey) issues.push({ field: 'secretKey', message: 'Stripe secret key is required.' });
  else if (chosenKey.length > 512 || !environment)
    issues.push({
      field: 'secretKey',
      message: 'Stripe secret key must use the sk_test_ or sk_live_ prefix and URL-safe text.',
    });
  const resultingEnvironment =
    environment ?? (!submittedKey && savedAccountMatches ? saved?.environment : undefined);
  const submittedWebhook = form.webhookSecret?.trim() ?? '';
  const webhookFallbackMatches = savedAccountMatches && resultingEnvironment === saved?.environment;
  const chosenWebhook =
    submittedWebhook || (webhookFallbackMatches ? saved?.webhookSecret : '') || '';
  if (!chosenWebhook)
    issues.push({ field: 'webhookSecret', message: 'Stripe webhook secret is required.' });
  else if (chosenWebhook.length > 512 || !STRIPE_WEBHOOK.test(chosenWebhook))
    issues.push({
      field: 'webhookSecret',
      message: 'Stripe webhook secret must start with whsec_ and contain URL-safe text.',
    });

  const appOrigin = normalizeAppOrigin(form.appOrigin, resultingEnvironment ?? null);
  if (!appOrigin)
    issues.push({
      field: 'appOrigin',
      message: 'App origin must be an https origin, or a local sandbox http origin.',
    });

  const priceIds: Partial<Record<PaymentPlanKey, string>> = {};
  for (const key of PAYMENT_PLAN_KEYS) {
    const raw = form.priceIds?.[key]?.trim() ?? '';
    const field = `priceIds.${key}` as const;
    if (!raw || raw.length > 200 || !STRIPE_PRICE.test(raw)) {
      issues.push({
        field,
        message: `${PAYMENT_PLANS[key].name} price ID must start with price_ and contain letters or numbers.`,
      });
      continue;
    }
    const earlier = PAYMENT_PLAN_KEYS.find((other) => priceIds[other] === raw);
    if (earlier)
      issues.push({
        field,
        message: `${PAYMENT_PLANS[key].name} price ID must differ from ${PAYMENT_PLANS[earlier].name} price ID.`,
      });
    else priceIds[key] = raw;
  }

  if (
    !accountValid ||
    !environment ||
    !chosenKey ||
    !chosenWebhook ||
    !appOrigin ||
    !isCompleteProductIds(priceIds)
  )
    return { config: null, issues };
  return {
    config: {
      environment,
      organizationId: accountId,
      appOrigin,
      accessToken: chosenKey,
      webhookSecret: chosenWebhook,
      productIds: priceIds,
    },
    issues,
  };
}

/**
 * Returns the normalized configuration for a stored row, or null when it is incomplete.
 * Uses the full normalizer without a fallback, because a stored row holds its own secrets.
 */
export function normalizeStoredConfig(
  row: Doc<'payment_providerConfigs'>
): NormalizedConfig | null {
  return normalizePolarStoredConfig(row);
}

function normalizePolarStoredConfig(row: Doc<'payment_providerConfigs'>): NormalizedConfig | null {
  return normalizeConfig(
    {
      environment: row.environment,
      organizationId: row.organizationId,
      appOrigin: row.appOrigin,
      accessToken: row.accessToken,
      webhookSecret: row.webhookSecret,
      productIds: row.productIds,
    },
    null
  ).config;
}

export function normalizeStripeStoredConfig(
  row: Doc<'payment_providerConfigs'>
): NormalizedConfig | null {
  if (row.provider !== 'stripe') return null;
  return normalizeStripeConfig(
    {
      appOrigin: row.appOrigin,
      accountId: row.organizationId,
      secretKey: row.accessToken,
      webhookSecret: row.webhookSecret,
      priceIds: row.productIds,
    },
    row
  ).config;
}

export function normalizeStoredConfigFor(
  row: Doc<'payment_providerConfigs'>
): NormalizedConfig | null {
  return row.provider === 'polar'
    ? normalizePolarStoredConfig(row)
    : normalizeStripeStoredConfig(row);
}

// ─── Singleton and revisions ─────────────────────────────────────────────────

/** Reads the one saved configuration row for a provider, or null when none exists. */
export function getProviderConfig(
  ctx: QueryCtx | MutationCtx,
  provider: PaymentProvider
): Promise<Doc<'payment_providerConfigs'> | null> {
  return ctx.db
    .query('payment_providerConfigs')
    .withIndex('by_provider', (q) => q.eq('provider', provider))
    .unique();
}

export function getPolarConfig(
  ctx: QueryCtx | MutationCtx
): Promise<Doc<'payment_providerConfigs'> | null> {
  return getProviderConfig(ctx, 'polar');
}

/** Opaque revision token: the row ID and its integer revision, joined by a colon. */
type RevisionSource = Pick<Doc<'payment_providerConfigs'>, '_id' | 'revision'>;

/** Returns the revision token for a stored row. */
export function revisionToken(row: RevisionSource): string {
  return `${row._id}:${row.revision}`;
}

/** Returns the revision token for a row, or null when the row is absent. */
export function configRevision(row: RevisionSource | null): string | null {
  return row ? revisionToken(row) : null;
}

/**
 * Throws `CONFLICT` when the caller's expected revision does not match the stored row.
 * A reset followed by a recreate changes the row ID, so an old token never matches.
 */
export function requireConfigRevision(
  row: RevisionSource | null,
  expectedRevision: string | null
): void {
  if (configRevision(row) !== expectedRevision) {
    throw appError('CONFLICT', 'Payment settings changed. Reload and try again.');
  }
}

// ─── Deployment gate and availability ────────────────────────────────────────

/**
 * Throws `FEATURE_DISABLED` when the deployment kill switch locks payments.
 * Setup calls use this after the admin permission check.
 */
export function requirePaymentsSetupEnabled(): void {
  if (featureFlags.disablePayments) {
    throw appError('FEATURE_DISABLED', 'Payments are disabled.');
  }
}

function unavailable(
  status: PaymentsDetails['status'],
  killSwitchOn: boolean
): { paymentsAvailable: false; paymentsDetails: PaymentsDetails } {
  return { paymentsAvailable: false, paymentsDetails: { status, killSwitchOn } };
}

/**
 * Computes effective payment availability for this deployment.
 * Returns before any payment table read when the kill switch is on.
 */
export function providerReadiness(row: Doc<'payment_providerConfigs'> | null): ProviderReadiness {
  if (!row || !normalizeStoredConfigFor(row)) return 'unconfigured';
  return row.enabled ? 'enabled' : 'disabled';
}

export async function readProviderSelection(ctx: QueryCtx | MutationCtx): Promise<{
  activeProvider: PaymentProvider | null;
  revision: string | null;
  explicit: boolean;
}> {
  const row = await ctx.db
    .query('payment_providerSelection')
    .withIndex('by_key', (q) => q.eq('key', 'active'))
    .unique();
  if (row)
    return {
      activeProvider: row.activeProvider,
      revision: `${row._id}:${row.revision}`,
      explicit: true,
    };
  const polar = await getPolarConfig(ctx);
  return {
    activeProvider: polar && normalizeStoredConfigFor(polar) ? 'polar' : null,
    revision: null,
    explicit: false,
  };
}

export async function getReadyProviderConfig(
  ctx: QueryCtx | MutationCtx,
  provider: PaymentProvider
): Promise<ActivePaymentsConfig | null> {
  const row = await getProviderConfig(ctx, provider);
  const normalized = row?.enabled ? normalizeStoredConfigFor(row) : null;
  return row && normalized
    ? { ...normalized, provider: row.provider, _id: row._id, revision: row.revision }
    : null;
}

export async function getPaymentsAvailability(
  ctx: QueryCtx | MutationCtx,
  includeProviderDetails = false
): Promise<PaymentsAvailability> {
  if (featureFlags.disablePayments) {
    const base = unavailable('disabled', true);
    return includeProviderDetails
      ? {
          ...base,
          activeProvider: null,
          providers: { polar: { status: 'unconfigured' }, stripe: { status: 'unconfigured' } },
        }
      : base;
  }
  const [polar, stripe, selection] = await Promise.all([
    getProviderConfig(ctx, 'polar'),
    getProviderConfig(ctx, 'stripe'),
    readProviderSelection(ctx),
  ]);
  const providers: ProviderDetails = {
    polar: { status: providerReadiness(polar) },
    stripe: { status: providerReadiness(stripe) },
  };
  const active = selection.activeProvider
    ? selection.activeProvider === 'polar'
      ? polar
      : stripe
    : null;
  const status = active ? providerReadiness(active) : 'unconfigured';
  const base: PaymentsAvailability = {
    paymentsAvailable: status === 'enabled',
    paymentsDetails: { status, killSwitchOn: false },
  };
  return includeProviderDetails
    ? { ...base, activeProvider: selection.activeProvider, providers }
    : base;
}

// ─── Active configuration for session and webhook operations ─────────────────

/**
 * Saved configuration that is enabled, complete, and allowed by the deployment switch.
 * Carries the row identity and revision so a caller can detect a later change.
 */
export type ActivePaymentsConfig = NormalizedConfig &
  PaymentScope &
  Pick<Doc<'payment_providerConfigs'>, '_id' | 'revision'>;

/**
 * Returns the active configuration. Throws `FEATURE_DISABLED` when the deployment switch is on,
 * the row is absent or disabled, or the saved values are incomplete. The switch is checked
 * first, so a locked deployment reads no payment table.
 */
export async function requirePaymentsConfig(
  ctx: QueryCtx | MutationCtx
): Promise<ActivePaymentsConfig> {
  requirePaymentsSetupEnabled();
  const row = await getPolarConfig(ctx);
  const normalized = row?.enabled ? normalizeStoredConfig(row) : null;
  if (!row || !normalized) throw appError('FEATURE_DISABLED', 'Payments are disabled.');
  return { ...normalized, provider: row.provider, _id: row._id, revision: row.revision };
}

// This function stays Polar-bound until checkout is provider-aware.

/** Returns the isolation fields that every payment read and write must match. */
export function scope(config: PaymentScope): PaymentScope {
  const { provider, environment, organizationId } = config;
  return { provider, environment, organizationId };
}

/**
 * Returns the user's highest-ranked subscription row in the scope, or null.
 * Rank is priority, then provider creation time, then subscription ID. Terminal rows
 * (priority 0) remain eligible so the portal can reach a customer with ended history.
 */
export function findCurrentSubscription(
  ctx: QueryCtx | MutationCtx,
  paymentScope: PaymentScope,
  userId: Id<'users'>
): Promise<Doc<'payment_subscriptions'> | null> {
  return ctx.db
    .query('payment_subscriptions')
    .withIndex('by_scope_user_priority', (q) =>
      q
        .eq('provider', paymentScope.provider)
        .eq('environment', paymentScope.environment)
        .eq('organizationId', paymentScope.organizationId)
        .eq('userId', userId)
    )
    .order('desc')
    .first();
}
