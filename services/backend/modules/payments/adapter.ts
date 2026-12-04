import type { NormalizedConfig } from './config';
import { testPolarConfig, type TestResult } from './polar';
import { testStripeConfig } from './stripe';
import type { PaymentProvider } from '../../config/paymentProviders';

export type PaymentAdapter = { test(config: NormalizedConfig): Promise<TestResult> };

export function paymentAdapter(provider: PaymentProvider): PaymentAdapter {
  return provider === 'polar'
    ? { test: (config) => testPolarConfig(config) }
    : { test: (config) => testStripeConfig(config) };
}
