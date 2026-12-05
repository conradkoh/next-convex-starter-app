import { describe, expect, it } from 'vitest';

import {
  mapProviderSaveFailure,
  POLAR_FORM_MODEL,
  STRIPE_FORM_MODEL,
  stripeModeLine,
} from './providerFormModel';

describe('stripeModeLine', () => {
  it('uses a neutral line when no key is available', () => {
    expect(stripeModeLine({ typedKey: '', savedMode: null, touched: false })).toEqual({
      text: 'Mode is detected from the secret key.',
      invalid: false,
    });
  });
  it('detects sandbox and production keys', () => {
    expect(stripeModeLine({ typedKey: 'sk_test_12345', savedMode: null, touched: true })).toEqual({
      text: 'Detected mode: Sandbox. Test keys do not charge real cards.',
      invalid: false,
    });
    expect(stripeModeLine({ typedKey: 'sk_live_12345', savedMode: null, touched: true })).toEqual({
      text: 'Detected mode: Production. Live keys charge real cards.',
      invalid: false,
    });
  });
  it('keeps partial and untouched invalid keys neutral', () => {
    expect(stripeModeLine({ typedKey: 'sk_', savedMode: null, touched: true })).toEqual({
      text: 'Mode is detected from the secret key.',
      invalid: false,
    });
    expect(stripeModeLine({ typedKey: 'not_a_key', savedMode: null, touched: false })).toEqual({
      text: 'Mode is detected from the secret key.',
      invalid: false,
    });
  });
  it('reports a touched invalid key', () => {
    expect(stripeModeLine({ typedKey: 'invalid_key', savedMode: null, touched: true })).toEqual({
      text: 'Stripe secret key must start with sk_test_ or sk_live.',
      invalid: true,
    });
  });
  it('shows the saved mode when the secret field is blank', () => {
    expect(stripeModeLine({ typedKey: '', savedMode: 'production', touched: false })).toEqual({
      text: 'Detected mode: Production. Live keys charge real cards.',
      invalid: false,
    });
  });
});

describe('provider form models', () => {
  it('maps provider validation fields and conflicts to form state', () => {
    expect(mapProviderSaveFailure('stripe', 'INVALID_INPUT', 'priceIds.pro')).toEqual({
      field: 'pro',
      conflict: false,
    });
    expect(mapProviderSaveFailure('polar', 'CONFLICT', 'unknown')).toEqual({
      field: undefined,
      conflict: true,
    });
  });
  it.each([POLAR_FORM_MODEL, STRIPE_FORM_MODEL])(
    '%s has distinct labels for its fields',
    (model) => {
      const labels = model.fieldOrder.map((key) => model.labels[key]);
      expect(labels.every((label) => typeof label === 'string' && label.length > 0)).toBe(true);
      expect(new Set(labels).size).toBe(labels.length);
    }
  );
});
