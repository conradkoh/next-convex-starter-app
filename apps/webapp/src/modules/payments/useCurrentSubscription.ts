'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useQueries } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { useSessionId } from 'convex-helpers/react/sessions';

import { toClientError } from '@/lib/errors';
import { usePaymentsAvailable } from '@/modules/app/useAppInfo';
import { useAuthState } from '@/modules/auth/AuthProvider';

export type CurrentSubscription = NonNullable<
  FunctionReturnType<typeof api.payments.getCurrentSubscription>
>;
export type CurrentSubscriptionState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; subscription: CurrentSubscription | null };

export function useCurrentSubscription(): CurrentSubscriptionState {
  const available = usePaymentsAvailable();
  const authState = useAuthState();
  const [sessionId] = useSessionId();
  const shouldQuery =
    available === true &&
    authState?.state === 'authenticated' &&
    authState.user.type === 'full' &&
    sessionId !== undefined;
  const results = useQueries(
    shouldQuery
      ? { current: { query: api.payments.getCurrentSubscription, args: { sessionId } } }
      : {}
  );
  if (available === false) return { status: 'unavailable' };
  if (available === null || authState === undefined) return { status: 'loading' };
  if (!shouldQuery) return { status: 'ready', subscription: null };
  const result = results.current;
  if (result instanceof Error) {
    if (toClientError(result).code === 'FEATURE_DISABLED') return { status: 'unavailable' };
    throw result;
  }
  if (result === undefined) return { status: 'loading' };
  return { status: 'ready', subscription: result ?? null };
}
