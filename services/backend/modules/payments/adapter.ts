import type { NormalizedConfig, ActivePaymentsConfig } from './config';
import {
  createPolarHostedCheckout,
  createPolarCustomerSession,
  readPolarCheckout,
  testPolarConfig,
  type TestResult,
} from './polar';
import {
  createStripeCheckout,
  createStripeCustomerSession,
  readStripeCheckout,
  testStripeConfig,
} from './stripe';
import type { PaymentPlanKey } from '../../config/paymentPlans';
import type { PaymentProvider } from '../../config/paymentProviders';

export type HostedCheckout = { url: string; checkoutId: string; expiresAt: number };
export type CheckoutInspection =
  | { kind: 'open'; url: string }
  | { kind: 'not_payable' }
  | { kind: 'completed'; subscriptionId: string }
  | { kind: 'pending' };

export type PaymentAdapter = {
  test(config: NormalizedConfig): Promise<TestResult>;
  createCheckout(
    config: ActivePaymentsConfig,
    input: { planKey: PaymentPlanKey; userId: string; email: string; attemptId: string }
  ): Promise<HostedCheckout>;
  readCheckout(
    config: ActivePaymentsConfig,
    input: { checkoutId: string; userId: string; catalogId: string; planKey: PaymentPlanKey }
  ): Promise<CheckoutInspection>;
  createCustomerSession(
    config: ActivePaymentsConfig,
    input: { customerId: string }
  ): Promise<{ url: string }>;
};

export function paymentAdapter(provider: PaymentProvider): PaymentAdapter {
  return provider === 'polar'
    ? {
        test: (config) => testPolarConfig(config),
        createCheckout: (config, input) => {
          const productId = config.productIds[input.planKey];
          return createPolarHostedCheckout(
            { ...config, productIds: { [input.planKey]: productId } },
            input
          );
        },
        readCheckout: (config, input) => readPolarCheckout(config, input),
        createCustomerSession: (config, input) => createPolarCustomerSession(config, input),
      }
    : {
        test: (config) => testStripeConfig(config),
        createCheckout: (config, input) => createStripeCheckout(config, input),
        readCheckout: (config, input) => readStripeCheckout(config, input),
        createCustomerSession: (config, input) => createStripeCustomerSession(config, input),
      };
}
