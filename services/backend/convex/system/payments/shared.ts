import type { PaymentEnvironment } from '../../../modules/payments/config';

/** Return the changed provider scope field, if either scope value changed. */
export function changedProviderScope(
  previous: { organizationId: string; environment: PaymentEnvironment } | null,
  next: { organizationId: string; environment: PaymentEnvironment },
  organizationField: 'organizationId' | 'accountId'
): 'organizationId' | 'accountId' | 'environment' | undefined {
  if (!previous) return undefined;
  if (previous.organizationId !== next.organizationId) return organizationField;
  if (previous.environment !== next.environment) return 'environment';
  return undefined;
}

/** Return a provider test failure with the same public issue format. */
export function invalidProviderTest(
  provider: 'Polar' | 'Stripe',
  issues: readonly { field: string; message: string }[]
) {
  return {
    success: false as const,
    message: `${provider} settings are incomplete or invalid.`,
    details: { issues: issues.map((issue) => `${issue.field}: ${issue.message}`) },
  };
}
