import { stripeEnvironmentFromKey } from '@workspace/backend/config/paymentProviders';
import type { PaymentProvider } from '@workspace/backend/config/paymentProviders';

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

export interface ProviderFormModel {
  provider: PaymentProvider;
  label: string;
  fieldOrder: readonly ProviderFieldKey[];
  fieldIds: Record<ProviderFieldKey, string>;
  labels: Record<ProviderFieldKey, string>;
  secretFields: readonly ProviderFieldKey[];
  planGroupLabel: string;
  planFieldSuffix: string;
  webhookHelp: string;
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
    accountId: 'polar-account-id',
    secretKey: 'polar-secret-key',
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
    accountId: '',
    secretKey: '',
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
    environment: 'stripe-mode',
    organizationId: '',
    accessToken: '',
  },
  labels: {
    accountId: 'Stripe account ID',
    secretKey: 'Stripe secret key',
    webhookSecret: 'Stripe webhook signing secret',
    appOrigin: 'Stripe app origin',
    basic: 'Stripe Basic price ID',
    pro: 'Stripe Pro price ID',
    business: 'Stripe Business price ID',
    environment: '',
    organizationId: '',
    accessToken: '',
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
