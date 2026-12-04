import type { PaymentPlanKey } from '@workspace/backend/config/paymentPlans';

export type PaymentsStatus = 'disabled' | 'unconfigured' | 'enabled';
export type SubscriptionStatus =
  'active' | 'trialing' | 'past_due' | 'canceled' | 'expired' | 'incomplete';
export type SubscriptionTone = 'positive' | 'caution' | 'critical' | 'neutral';

export function formatPlanPrice(amountCents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amountCents / 100);
}

export function formatBillingDate(ms: number): string {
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

export const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  active: 'Active',
  trialing: 'Trialing',
  past_due: 'Past due',
  canceled: 'Canceled',
  expired: 'Expired',
  incomplete: 'Incomplete',
};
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

export function describeSubscription(input: {
  planKey: PaymentPlanKey;
  status: SubscriptionStatus;
  providerStatus:
    | 'incomplete'
    | 'incomplete_expired'
    | 'trialing'
    | 'active'
    | 'past_due'
    | 'canceled'
    | 'unpaid'
    | 'paused'
    | 'trial_ended';
  currentPeriodEnd: number;
  endedAt: number | null;
  cancelAtPeriodEnd: boolean;
  canStartCheckout: boolean;
}): SubscriptionPresentation {
  const date = (label: SubscriptionPresentation['dateLabel'], value: number | null) => ({
    dateLabel: label,
    dateValue: value === null ? null : formatBillingDate(value),
  });
  const base = { canRestart: input.canStartCheckout };
  if (input.providerStatus === 'paused')
    return {
      ...base,
      label: 'Paused',
      tone: 'caution',
      ...date(
        input.cancelAtPeriodEnd ? 'Access ends' : null,
        input.cancelAtPeriodEnd ? input.currentPeriodEnd : null
      ),
      note: 'This subscription is paused. Manage it in billing to resume it.',
    };
  if (input.status === 'past_due')
    return {
      ...base,
      label: 'Past due',
      tone: 'caution',
      ...date(
        input.cancelAtPeriodEnd ? 'Access ends' : null,
        input.cancelAtPeriodEnd ? input.currentPeriodEnd : null
      ),
      note: 'Polar could not collect the latest payment. Update your payment method in billing to keep access.',
    };
  if (input.status === 'incomplete')
    return {
      ...base,
      label: 'Incomplete',
      tone: 'caution',
      ...date(null, null),
      note: 'Polar has not finished setting up this subscription. Manage it in billing to finish setup.',
    };
  if (input.status === 'expired')
    return {
      ...base,
      label: 'Expired',
      tone: 'critical',
      ...date(input.endedAt !== null ? 'Access ended' : null, input.endedAt),
      note: 'This subscription has ended.',
    };
  if (input.status === 'canceled')
    return {
      ...base,
      label: 'Canceled',
      tone: 'neutral',
      ...date(
        input.endedAt !== null ? 'Access ended' : input.cancelAtPeriodEnd ? 'Access ends' : null,
        input.endedAt ?? (input.cancelAtPeriodEnd ? input.currentPeriodEnd : null)
      ),
      note: 'This subscription has ended.',
    };
  if (input.cancelAtPeriodEnd)
    return {
      ...base,
      label: 'Cancels at period end',
      tone: 'caution',
      ...date('Access ends', input.currentPeriodEnd),
      note: 'Your subscription will not renew. You keep access until the date shown.',
    };
  if (input.status === 'trialing')
    return {
      ...base,
      label: 'Trialing',
      tone: 'positive',
      ...date('Next renewal', input.currentPeriodEnd),
      note: 'Trial access is active until the renewal date.',
    };
  return {
    ...base,
    label: 'Active',
    tone: 'positive',
    ...date('Next renewal', input.currentPeriodEnd),
    note: null,
  };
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
