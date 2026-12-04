import { describe, expect, it } from 'vitest';

import { describeSubscription, formatPlanPrice } from './format';

const base = { planKey: 'basic' as const, providerStatus: 'active' as const, currentPeriodEnd: Date.UTC(2027, 2, 4), endedAt: null, cancelAtPeriodEnd: false, canStartCheckout: false };

describe('subscription formatting', () => {
  it.each([
    ['active', 'active', false, 'Active', 'positive', 'Next renewal'],
    ['trialing', 'trialing', false, 'Trialing', 'positive', 'Next renewal'],
    ['past_due', 'past_due', false, 'Past due', 'caution', null],
    ['incomplete', 'incomplete', false, 'Incomplete', 'caution', null],
    ['active', 'paused', false, 'Paused', 'caution', null],
    ['expired', 'incomplete_expired', false, 'Expired', 'critical', null],
    ['canceled', 'canceled', true, 'Canceled', 'neutral', 'Access ends'],
  ] as const)('%s / %s maps to %s', (status, providerStatus, cancelAtPeriodEnd, label, tone, dateLabel) => {
    const presentation = describeSubscription({ ...base, status, providerStatus, cancelAtPeriodEnd });
    expect(presentation).toMatchObject({ label, tone, dateLabel });
  });
  it('formats plan price without cents', () => expect(formatPlanPrice(2500)).toBe('$25'));
  it('uses the trial note', () => expect(describeSubscription({ ...base, status: 'trialing', providerStatus: 'trialing' }).note).toBe('Trial access is active until the renewal date.'));
});
