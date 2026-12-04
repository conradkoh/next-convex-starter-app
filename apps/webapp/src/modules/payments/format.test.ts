import { describe, expect, it } from 'vitest';

import { describeSubscription, formatPlanPrice } from './format';

const base = {
  planKey: 'basic' as const,
  providerStatus: 'active' as const,
  currentPeriodEnd: Date.UTC(2027, 2, 4),
  endedAt: null,
  cancelAtPeriodEnd: false,
  canStartCheckout: false,
};

describe('subscription formatting', () => {
  it.each([
    ['active', 'active', false, 'Active', 'positive', 'Next renewal'],
    ['trialing', 'trialing', false, 'Trialing', 'positive', 'Next renewal'],
    ['past_due', 'past_due', false, 'Past due', 'caution', null],
    ['incomplete', 'incomplete', false, 'Incomplete', 'caution', null],
    ['active', 'paused', false, 'Paused', 'caution', null],
    ['active', 'paused', true, 'Paused', 'caution', 'Access ends'],
    ['past_due', 'past_due', true, 'Past due', 'caution', 'Access ends'],
    ['expired', 'incomplete_expired', false, 'Expired', 'critical', null],
    ['canceled', 'canceled', true, 'Canceled', 'neutral', 'Access ends'],
    ['active', 'active', true, 'Cancels at period end', 'caution', 'Access ends'],
  ] as const)(
    '%s / %s maps to %s',
    (status, providerStatus, cancelAtPeriodEnd, label, tone, dateLabel) => {
      const presentation = describeSubscription(
        {
          ...base,
          status,
          providerStatus,
          cancelAtPeriodEnd,
        },
        'Polar'
      );
      expect(presentation).toMatchObject({ label, tone, dateLabel });
    }
  );
  it('formats plan price without cents', () => expect(formatPlanPrice(2500)).toBe('$25'));
  it('uses the trial note', () =>
    expect(
      describeSubscription({ ...base, status: 'trialing', providerStatus: 'trialing' }, 'Polar')
        .note
    ).toBe('Trial access is active until the renewal date.'));
  it('shows Access ended only when the backend recorded an end date', () => {
    expect(
      describeSubscription(
        {
          ...base,
          status: 'expired',
          providerStatus: 'incomplete_expired',
          endedAt: Date.UTC(2027, 2, 4),
        },
        'Polar'
      )
    ).toMatchObject({ dateLabel: 'Access ended', dateValue: 'Mar 4, 2027' });
    expect(
      describeSubscription(
        {
          ...base,
          status: 'canceled',
          providerStatus: 'canceled',
          endedAt: Date.UTC(2027, 2, 4),
          cancelAtPeriodEnd: false,
        },
        'Polar'
      )
    ).toMatchObject({ dateLabel: 'Access ended', dateValue: 'Mar 4, 2027' });
  });
  it.each([
    [
      'past_due',
      'past_due',
      'Polar could not collect the latest payment. Update your payment method in billing to keep access.',
    ],
    ['active', 'paused', 'This subscription is paused. Manage it in billing to resume it.'],
    [
      'incomplete',
      'incomplete',
      'Polar has not finished setting up this subscription. Manage it in billing to finish setup.',
    ],
    ['canceled', 'canceled', 'This subscription has ended.'],
    ['expired', 'incomplete_expired', 'This subscription has ended.'],
  ] as const)('uses the exact %s note', (status, providerStatus, note) => {
    expect(describeSubscription({ ...base, status, providerStatus }, 'Polar').note).toBe(note);
  });
});

describe('provider-specific subscription notes', () => {
  it.each([
    [
      'past_due',
      'past_due',
      'Stripe could not collect the latest payment. Update your payment method in billing to keep access.',
    ],
    [
      'incomplete',
      'incomplete',
      'Stripe has not finished setting up this subscription. Manage it in billing to finish setup.',
    ],
  ] as const)('names Stripe for %s', (status, providerStatus, note) => {
    expect(describeSubscription({ ...base, status, providerStatus }, 'Stripe').note).toBe(note);
  });

  it('does not use Polar when the owning provider is Stripe', () => {
    for (const status of ['past_due', 'incomplete'] as const) {
      const presentation = describeSubscription(
        { ...base, status, providerStatus: status },
        'Stripe'
      );
      expect(presentation.note).not.toContain('Polar');
    }
  });
});
