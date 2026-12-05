import type { PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import { stripeEnvironmentFromKey } from '@workspace/backend/config/paymentProviders';
import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';

export type ProviderFormValues =
  | {
      provider: 'polar';
      environment: 'sandbox' | 'production';
      appOrigin: string;
      organizationId: string;
      accessToken?: string;
      webhookSecret?: string;
      productIds: Record<PaymentPlanKey, string>;
    }
  | {
      provider: 'stripe';
      appOrigin: string;
      accountId: string;
      secretKey?: string;
      webhookSecret?: string;
      priceIds: Record<PaymentPlanKey, string>;
    };
export type ProviderAdminConfig =
  | NonNullable<FunctionReturnType<typeof api.system.payments.polar.getConfig>['config']>
  | NonNullable<FunctionReturnType<typeof api.system.payments.stripe.getConfig>['config']>;
type WriteResult = FunctionReturnType<typeof api.system.payments.polar.updateConfig>;
type TestResult = FunctionReturnType<typeof api.system.payments.polar.testConfig>;
type Readiness = 'enabled' | 'disabled' | 'unconfigured';
export type Props = {
  model: ProviderFormModel;
  config: ProviderAdminConfig | null;
  webhookUrl: string | null;
  readiness: Readiness;
  isActive: boolean;
  hasNonterminalSubscriptions: boolean;
  onSave: (values: ProviderFormValues, expectedRevision: string | null) => Promise<WriteResult>;
  onTest: (values: ProviderFormValues) => Promise<TestResult>;
  onToggle: (enabled: boolean, expectedRevision: string | null) => Promise<void>;
  onReset: (expectedRevision: string | null) => Promise<WriteResult>;
  onDirtyChange: (dirty: boolean) => void;
};
export type ProviderConfigFormProps = Props;
export type Draft = {
  environment: 'sandbox' | 'production';
  appOrigin: string;
  organizationId: string;
  accountId: string;
  accessToken: string;
  secretKey: string;
  webhookSecret: string;
  productIds: Record<PaymentPlanKey, string>;
  priceIds: Record<PaymentPlanKey, string>;
};
export type FormResult = {
  variant: 'default' | 'destructive';
  title: string;
  message: string;
  issues?: string[];
  conflict?: boolean;
} | null;

export const emptyDraft = (): Draft => ({
  environment: 'sandbox',
  appOrigin: '',
  organizationId: '',
  accountId: '',
  accessToken: '',
  secretKey: '',
  webhookSecret: '',
  productIds: { basic: '', pro: '', business: '' },
  priceIds: { basic: '', pro: '', business: '' },
});

export type ProviderFieldKey =
  | 'environment'
  | 'appOrigin'
  | 'organizationId'
  | 'accessToken'
  | 'webhookSecret'
  | 'accountId'
  | 'secretKey'
  | 'basic'
  | 'pro'
  | 'business';

export function mapProviderSaveFailure(
  provider: 'polar' | 'stripe',
  code: string | null,
  field: unknown
): { field: ProviderFieldKey | undefined; conflict: boolean } {
  const stripeFields: Record<string, ProviderFieldKey> = {
    accountId: 'accountId',
    secretKey: 'secretKey',
    webhookSecret: 'webhookSecret',
    appOrigin: 'appOrigin',
    'priceIds.basic': 'basic',
    'priceIds.pro': 'pro',
    'priceIds.business': 'business',
  };
  const polarFields: Record<string, ProviderFieldKey> = {
    environment: 'environment',
    appOrigin: 'appOrigin',
    organizationId: 'organizationId',
    accessToken: 'accessToken',
    webhookSecret: 'webhookSecret',
    'productIds.basic': 'basic',
    'productIds.pro': 'pro',
    'productIds.business': 'business',
  };
  const fields = provider === 'stripe' ? stripeFields : polarFields;
  return {
    field: typeof field === 'string' ? fields[field] : undefined,
    conflict: code === 'CONFLICT',
  };
}

type PolarFieldKey = Exclude<ProviderFieldKey, 'accountId' | 'secretKey'>;
type StripeFieldKey = Exclude<ProviderFieldKey, 'environment' | 'organizationId' | 'accessToken'>;
type ProviderFormModelBase = {
  label: string;
  fieldIds: Partial<Record<ProviderFieldKey, string>>;
  labels: Partial<Record<ProviderFieldKey, string>>;
  secretFields: readonly ProviderFieldKey[];
  planGroupLabel: string;
  planFieldSuffix: string;
  webhookHelp: string;
};
export type ProviderFormModel =
  | (ProviderFormModelBase & { provider: 'polar'; fieldOrder: readonly PolarFieldKey[] })
  | (ProviderFormModelBase & { provider: 'stripe'; fieldOrder: readonly StripeFieldKey[] });

export const SECRET_FIELDS = new Set<ProviderFieldKey>([
  'accessToken',
  'secretKey',
  'webhookSecret',
]);
export const LOCKED_FIELDS = {
  polar: ['environment', 'organizationId'],
  stripe: ['accountId'],
} as const satisfies Record<'polar' | 'stripe', readonly ProviderFieldKey[]>;

export function labelFor(model: ProviderFormModel, key: ProviderFieldKey): string {
  const label = model.labels[key];
  if (!label) throw new Error(`Missing ${model.provider} field label: ${key}`);
  return label;
}

export function idFor(model: ProviderFormModel, key: ProviderFieldKey): string {
  const id = model.fieldIds[key];
  if (!id) throw new Error(`Missing ${model.provider} field ID: ${key}`);
  return id;
}

export const POLAR_FORM_MODEL: ProviderFormModel = {
  provider: 'polar',
  label: 'Polar',
  fieldOrder: [
    'environment',
    'appOrigin',
    'organizationId',
    'accessToken',
    'webhookSecret',
    'basic',
    'pro',
    'business',
  ],
  fieldIds: {
    environment: 'polar-environment',
    appOrigin: 'polar-app-origin',
    organizationId: 'polar-organization-id',
    accessToken: 'polar-access-token',
    webhookSecret: 'polar-webhook-secret',
    basic: 'polar-product-basic',
    pro: 'polar-product-pro',
    business: 'polar-product-business',
  },
  labels: {
    environment: 'Polar environment',
    appOrigin: 'Polar app origin',
    organizationId: 'Polar organization ID',
    accessToken: 'Polar access token',
    webhookSecret: 'Polar webhook secret',
    basic: 'Polar Basic product ID',
    pro: 'Polar Pro product ID',
    business: 'Polar Business product ID',
  },
  secretFields: ['accessToken', 'webhookSecret'],
  planGroupLabel: 'Plan products',
  planFieldSuffix: 'product ID',
  webhookHelp: "Paste this into Polar's webhook settings.",
};

export const STRIPE_FORM_MODEL: ProviderFormModel = {
  provider: 'stripe',
  label: 'Stripe',
  fieldOrder: ['accountId', 'secretKey', 'webhookSecret', 'appOrigin', 'basic', 'pro', 'business'],
  fieldIds: {
    accountId: 'stripe-account-id',
    secretKey: 'stripe-secret-key',
    webhookSecret: 'stripe-webhook-secret',
    appOrigin: 'stripe-app-origin',
    basic: 'stripe-price-basic',
    pro: 'stripe-price-pro',
    business: 'stripe-price-business',
  },
  labels: {
    accountId: 'Stripe account ID',
    secretKey: 'Stripe secret key',
    webhookSecret: 'Stripe webhook signing secret',
    appOrigin: 'Stripe app origin',
    basic: 'Stripe Basic price ID',
    pro: 'Stripe Pro price ID',
    business: 'Stripe Business price ID',
  },
  secretFields: ['secretKey', 'webhookSecret'],
  planGroupLabel: 'Plan prices',
  planFieldSuffix: 'price ID',
  webhookHelp: "Paste this into Stripe's webhook settings.",
};

export function stripeModeLine(input: {
  typedKey: string;
  savedMode: 'sandbox' | 'production' | null;
  touched: boolean;
}): { text: string; invalid: boolean } {
  const { typedKey, savedMode, touched } = input;
  const key = typedKey.trim();
  const mode = key ? stripeEnvironmentFromKey(key) : savedMode;
  if (mode === 'sandbox')
    return { text: 'Detected mode: Sandbox. Test keys do not charge real cards.', invalid: false };
  if (mode === 'production')
    return { text: 'Detected mode: Production. Live keys charge real cards.', invalid: false };
  if (key && touched && key.length >= 8) {
    return { text: 'Stripe secret key must start with sk_test_ or sk_live.', invalid: true };
  }
  return { text: 'Mode is detected from the secret key.', invalid: false };
}
