import type { PaymentEnvironment } from '../modules/payments/config';

export const PAYMENT_PROVIDERS = ['polar', 'stripe'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_PROVIDER_LABELS: Record<PaymentProvider, string> = {
  polar: 'Polar',
  stripe: 'Stripe',
};

const STRIPE_KEY = /^sk_(test|live)_[A-Za-z0-9._~-]+$/;

export function stripeEnvironmentFromKey(value: string): PaymentEnvironment | null {
  const match = STRIPE_KEY.exec(value);
  if (!match) return null;
  return match[1] === 'test' ? 'sandbox' : 'production';
}
