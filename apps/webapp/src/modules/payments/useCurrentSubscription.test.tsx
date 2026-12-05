import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBillingSubscriptions } from './useCurrentSubscription';

const mocks = vi.hoisted(() => ({
  deploymentOpen: true as boolean | null,
  authState: { state: 'authenticated', user: { type: 'full' } } as unknown,
  sessionId: 'session-1' as string | undefined,
  useQueries: vi.fn((_queries: unknown) => ({ billing: undefined as unknown })),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { payments: { getBillingSubscriptions: 'getBillingSubscriptions' } },
}));
vi.mock('convex/react', () => ({ useQueries: mocks.useQueries }));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => [mocks.sessionId, vi.fn(), Promise.resolve(mocks.sessionId)],
}));
vi.mock('@/modules/app/useAppInfo', () => ({
  usePaymentsDeploymentOpen: () => mocks.deploymentOpen,
}));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.authState }));

describe('useBillingSubscriptions', () => {
  beforeEach(() => {
    mocks.deploymentOpen = true;
    mocks.authState = { state: 'authenticated', user: { type: 'full' } };
    mocks.sessionId = 'session-1';
    mocks.useQueries.mockReset().mockReturnValue({ billing: undefined });
  });

  it('returns unavailable without querying when deployment is closed', () => {
    mocks.deploymentOpen = false;
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'unavailable',
    });
    expect(mocks.useQueries).toHaveBeenCalledWith({});
  });

  it('returns loading while auth state is unknown', () => {
    mocks.authState = undefined;
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'loading',
    });
  });

  it('keeps the query map stable across re-renders', () => {
    mocks.useQueries.mockReturnValue({ billing: { cards: [], hasBlockingSubscription: false } });
    const { rerender } = renderHook(() => useBillingSubscriptions());
    const queryMap = mocks.useQueries.mock.calls[0]?.[0];
    rerender();
    expect(mocks.useQueries.mock.calls[1]?.[0]).toBe(queryMap);
  });

  it('returns loading while deployment state is unknown', () => {
    mocks.deploymentOpen = null;
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'loading',
    });
  });

  it.each([
    ['anonymous', { state: 'authenticated', user: { type: 'anonymous' } }],
    ['logged out', { state: 'unauthenticated' }],
  ])('returns empty billing for %s without querying', (_name, authState) => {
    mocks.authState = authState;
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'ready',
      billing: { cards: [], hasBlockingSubscription: false },
    });
    expect(mocks.useQueries).toHaveBeenCalledWith({});
  });

  it('queries subscriptions for a full user while checkout is unready', () => {
    mocks.deploymentOpen = true;
    mocks.useQueries.mockReturnValue({ billing: { cards: [], hasBlockingSubscription: false } });
    renderHook(() => useBillingSubscriptions());
    expect(mocks.useQueries).toHaveBeenCalledWith({
      billing: { query: 'getBillingSubscriptions', args: { sessionId: 'session-1' } },
    });
  });

  it('keeps loading while the billing result is undefined', () => {
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'loading',
    });
  });

  it('passes through the billing result', () => {
    const billing = { cards: [], hasBlockingSubscription: false };
    mocks.useQueries.mockReturnValue({ billing });
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'ready',
      billing,
    });
  });

  it('maps FEATURE_DISABLED to unavailable', () => {
    mocks.useQueries.mockReturnValue({
      billing: Object.assign(new Error('disabled'), {
        data: { code: 'FEATURE_DISABLED', message: 'Payments are disabled.' },
      }),
    });
    expect(renderHook(() => useBillingSubscriptions()).result.current).toEqual({
      status: 'unavailable',
    });
  });

  it('throws other query errors', () => {
    const error = new Error('failed');
    mocks.useQueries.mockReturnValue({ billing: error });
    expect(() => renderHook(() => useBillingSubscriptions())).toThrow(error);
  });
});
