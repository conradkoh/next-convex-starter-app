/**
 * Public payment plan catalog.
 *
 * Keep this module free of server data and runtime dependencies. Clients and
 * servers both import it, so it must stay safe to bundle for the browser.
 */

/** Plan catalog. Object key order defines display order. Amounts use USD cents. */
export const PAYMENT_PLANS = {
  basic: { name: 'Basic', amountCents: 1000, description: 'For individuals.' },
  pro: { name: 'Pro', amountCents: 2500, description: 'For growing teams.' },
  business: { name: 'Business', amountCents: 5000, description: 'For organizations.' },
} as const;

/** Stable plan key. Stored in the database and sent by clients. */
export type PaymentPlanKey = keyof typeof PAYMENT_PLANS;

/** ISO 4217 currency code in lowercase, as Polar expects. */
export const PAYMENT_CURRENCY = 'usd';

/** Billing interval unit for every plan. */
export const PAYMENT_INTERVAL = 'month';

/** Number of billing intervals per charge for every plan. */
export const PAYMENT_INTERVAL_COUNT = 1;
