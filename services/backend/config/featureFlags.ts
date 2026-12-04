import type { SignupMethod } from './signupMethods';

export const featureFlags = {
  disableLogin: false,
  /**
   * Deployment kill switch for Polar payments. `true` locks all payment features,
   * including admin setup, until a deployment changes this value.
   * Default `true` keeps payments off in downstream forks that pull this change.
   */
  disablePayments: true,
  /** null or [] = signups disabled. Default ['self'] preserves current open self-signup. */
  allowedSignupMethods: ['self'] as SignupMethod[] | null,
};
