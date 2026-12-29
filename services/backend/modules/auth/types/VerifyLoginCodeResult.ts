import type { Doc } from '../../../convex/_generated/dataModel';

/**
 * Result of the `verifyLoginCode` mutation.
 * Each failure branch carries a stable reason and a user-safe message.
 * Only the `rate_limited` branch carries `retryAfter`.
 */
export type VerifyLoginCodeResult =
  | {
      success: true;
      message: string;
      user: Doc<'users'>;
    }
  | {
      success: false;
      reason: 'feature_disabled' | 'invalid_code' | 'code_expired' | 'user_not_found';
      message: string;
    }
  | {
      success: false;
      reason: 'rate_limited';
      message: string;
      retryAfter: number;
    };
