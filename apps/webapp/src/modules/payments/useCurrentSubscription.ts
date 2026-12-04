'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useQueries } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { useSessionId } from 'convex-helpers/react/sessions';
import { useMemo } from 'react';

import { toClientError } from '@/lib/errors';
import { usePaymentsDeploymentOpen } from '@/modules/app/useAppInfo';
import { useAuthState } from '@/modules/auth/AuthProvider';

const NO_QUERIES = {} as const;

export type BillingSubscriptions = FunctionReturnType<typeof api.payments.getBillingSubscriptions>;
export type BillingCard = BillingSubscriptions['cards'][number];
export type BillingState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; billing: BillingSubscriptions };

const EMPTY_BILLING: BillingSubscriptions = { cards: [], hasBlockingSubscription: false };

export function useBillingSubscriptions(): BillingState {
  const deploymentOpen = usePaymentsDeploymentOpen();
  const authState = useAuthState();
  const [sessionId] = useSessionId();
  const shouldQuery =
    deploymentOpen === true &&
    authState?.state === 'authenticated' &&
    authState.user.type === 'full' &&
    sessionId !== undefined;
  const queries = useMemo(
    () =>
      shouldQuery
        ? { billing: { query: api.payments.getBillingSubscriptions, args: { sessionId } } }
        : NO_QUERIES,
    [shouldQuery, sessionId]
  );
  const results = useQueries(queries);
  if (deploymentOpen === false) return { status: 'unavailable' };
  if (deploymentOpen === null || authState === undefined) return { status: 'loading' };
  if (!shouldQuery) return { status: 'ready', billing: EMPTY_BILLING };
  const result = results.billing;
  if (result instanceof Error) {
    if (toClientError(result).code === 'FEATURE_DISABLED') return { status: 'unavailable' };
    throw result;
  }
  if (result === undefined) return { status: 'loading' };
  return { status: 'ready', billing: result ?? EMPTY_BILLING };
}
