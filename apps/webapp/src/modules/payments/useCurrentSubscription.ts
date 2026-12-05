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

function queryBillingState(
  deploymentOpen: boolean | null,
  authState: ReturnType<typeof useAuthState>
): 'loading' | 'unavailable' | 'skip' | 'query' {
  if (deploymentOpen === false) return 'unavailable';
  if (deploymentOpen === null || authState === undefined) return 'loading';
  if (authState?.state === 'authenticated' && authState.user.type === 'full') return 'query';
  return 'skip';
}

function resolveBillingResult(result: unknown): BillingState {
  if (result instanceof Error) {
    if (toClientError(result).code === 'FEATURE_DISABLED') return { status: 'unavailable' };
    throw result;
  }
  if (result === undefined) return { status: 'loading' };
  return { status: 'ready', billing: (result as BillingSubscriptions | null) ?? EMPTY_BILLING };
}

export function useBillingSubscriptions(): BillingState {
  const deploymentOpen = usePaymentsDeploymentOpen();
  const authState = useAuthState();
  const [sessionId] = useSessionId();
  const queryState = queryBillingState(deploymentOpen, authState);
  const shouldQuery = queryState === 'query' && sessionId !== undefined;
  const queries = useMemo(
    () =>
      shouldQuery
        ? { billing: { query: api.payments.getBillingSubscriptions, args: { sessionId } } }
        : NO_QUERIES,
    [shouldQuery, sessionId]
  );
  const results = useQueries(queries);
  if (queryState === 'unavailable') return { status: 'unavailable' };
  if (queryState === 'loading') return { status: 'loading' };
  if (!shouldQuery) return { status: 'ready', billing: EMPTY_BILLING };
  return resolveBillingResult(results.billing);
}
