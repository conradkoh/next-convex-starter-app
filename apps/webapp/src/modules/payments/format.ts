import type { BillingCard } from './useCurrentSubscription';

export type PaymentsStatus = 'disabled' | 'unconfigured' | 'enabled';
export type SubscriptionSummary = Pick<
  BillingCard,
  | 'planKey'
  | 'status'
  | 'providerStatus'
  | 'currentPeriodEnd'
  | 'endedAt'
  | 'cancelAtPeriodEnd'
  | 'canStartCheckout'
>;
type ProviderStatus = SubscriptionSummary['providerStatus'];
export type SubscriptionTone = 'positive' | 'caution' | 'critical' | 'neutral';

export function formatPlanPrice(amountCents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amountCents / 100);
}

function formatBillingDate(ms: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(ms);
}

export function formatSavedAt(ms: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(ms);
}

export const TONE_TEXT_CLASS: Record<SubscriptionTone, string> = {
  positive: 'text-emerald-700 dark:text-emerald-400',
  caution: 'text-amber-700 dark:text-amber-400',
  critical: 'text-red-700 dark:text-red-400',
  neutral: 'text-muted-foreground',
};
export const TONE_DOT_CLASS: Record<SubscriptionTone, string> = {
  positive: 'rounded-full bg-emerald-700 dark:bg-emerald-400',
  caution: 'rounded-full bg-amber-700 dark:bg-amber-400',
  critical: 'rounded-full bg-red-700 dark:bg-red-400',
  neutral: 'rounded-full bg-muted-foreground',
};
export interface SubscriptionPresentation {
  label: string;
  tone: SubscriptionTone;
  dateLabel: 'Next renewal' | 'Access ends' | 'Access ended' | null;
  dateValue: string | null;
  note: string | null;
  canRestart: boolean;
}

export function describeSubscription(
  input: SubscriptionSummary,
  providerLabel: string
): SubscriptionPresentation {
  if (isPausedProviderStatus(input.providerStatus)) return pausedPresentation(input);
  if (input.cancelAtPeriodEnd && (input.status === 'active' || input.status === 'trialing'))
    return cancellationPresentation(input);
  return subscriptionPresentations(input.status, providerLabel, input);
}

function datePresentation(
  label: SubscriptionPresentation['dateLabel'],
  value: number | null
): Pick<SubscriptionPresentation, 'dateLabel' | 'dateValue'> {
  return { dateLabel: label, dateValue: value === null ? null : formatBillingDate(value) };
}

function cancellationPresentation(input: SubscriptionSummary): SubscriptionPresentation {
  return {
    canRestart: input.canStartCheckout,
    label: 'Cancels at period end',
    tone: 'caution',
    ...datePresentation('Access ends', input.currentPeriodEnd),
    note: 'Your subscription will not renew. You keep access until the date shown.',
  };
}

function pausedPresentation(input: SubscriptionSummary): SubscriptionPresentation {
  const hasScheduledEnd = input.cancelAtPeriodEnd;
  return {
    canRestart: input.canStartCheckout,
    label: 'Paused',
    tone: 'caution',
    ...datePresentation(
      hasScheduledEnd ? 'Access ends' : null,
      hasScheduledEnd ? input.currentPeriodEnd : null
    ),
    note: 'This subscription is paused. Manage it in billing to resume it.',
  };
}

function subscriptionPresentations(
  status: SubscriptionSummary['status'],
  providerLabel: string,
  input: SubscriptionSummary
): SubscriptionPresentation {
  const base = { canRestart: input.canStartCheckout };
  const presentations: Record<SubscriptionSummary['status'], SubscriptionPresentation> = {
    past_due: {
      ...base,
      label: 'Past due',
      tone: 'caution',
      ...datePresentation(
        input.cancelAtPeriodEnd ? 'Access ends' : null,
        input.cancelAtPeriodEnd ? input.currentPeriodEnd : null
      ),
      note: `${providerLabel} could not collect the latest payment. Update your payment method in billing to keep access.`,
    },
    incomplete: {
      ...base,
      label: 'Incomplete',
      tone: 'caution',
      ...datePresentation(null, null),
      note: `${providerLabel} has not finished setting up this subscription. Manage it in billing to finish setup.`,
    },
    expired: {
      ...base,
      label: 'Expired',
      tone: 'critical',
      ...datePresentation(input.endedAt !== null ? 'Access ended' : null, input.endedAt),
      note: 'This subscription has ended.',
    },
    canceled: {
      ...base,
      label: 'Canceled',
      tone: 'neutral',
      ...datePresentation(
        input.endedAt !== null ? 'Access ended' : input.cancelAtPeriodEnd ? 'Access ends' : null,
        input.endedAt ?? (input.cancelAtPeriodEnd ? input.currentPeriodEnd : null)
      ),
      note: 'This subscription has ended.',
    },
    trialing: {
      ...base,
      label: 'Trialing',
      tone: 'positive',
      ...datePresentation('Next renewal', input.currentPeriodEnd),
      note: 'Trial access is active until the renewal date.',
    },
    active: {
      ...base,
      label: 'Active',
      tone: 'positive',
      ...datePresentation('Next renewal', input.currentPeriodEnd),
      note: null,
    },
  };
  return presentations[status];
}

function isPausedProviderStatus(status: ProviderStatus): boolean {
  switch (status) {
    case 'incomplete':
    case 'incomplete_expired':
    case 'trialing':
    case 'active':
    case 'past_due':
    case 'canceled':
    case 'unpaid':
    case 'trial_ended':
      return false;
    case 'paused':
      return true;
    default:
      return assertNever(status);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled payment status: ${String(value)}`);
}

export const PAYMENTS_STATUS_LABEL: Record<PaymentsStatus, string> = {
  enabled: 'Enabled',
  disabled: 'Disabled',
  unconfigured: 'Unconfigured',
};
export const PAYMENTS_STATUS_TONE: Record<PaymentsStatus, SubscriptionTone> = {
  enabled: 'positive',
  disabled: 'caution',
  unconfigured: 'critical',
};
