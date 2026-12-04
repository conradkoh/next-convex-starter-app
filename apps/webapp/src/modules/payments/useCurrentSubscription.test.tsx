import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCurrentSubscription } from './useCurrentSubscription';

const mocks = vi.hoisted(() => ({
  available: true as boolean | null,
  authState: { state: 'authenticated', user: { type: 'full' } } as unknown,
  sessionId: 'session-1' as string | undefined,
  useQueries: vi.fn((_queries: unknown) => ({ current: null })),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { payments: { getCurrentSubscription: 'getCurrentSubscription' } },
}));
vi.mock('convex/react', () => ({ useQueries: mocks.useQueries }));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => [mocks.sessionId, vi.fn(), Promise.resolve(mocks.sessionId)],
}));
vi.mock('@/modules/app/useAppInfo', () => ({ usePaymentsAvailable: () => mocks.available }));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.authState }));

describe('useCurrentSubscription', () => {
  beforeEach(() => {
    mocks.available = true;
    mocks.authState = { state: 'authenticated', user: { type: 'full' } };
    mocks.sessionId = 'session-1';
    mocks.useQueries.mockClear();
  });

  it('keeps the useQueries argument stable across re-renders', () => {
    const { rerender } = renderHook(() => useCurrentSubscription());
    const initialQueries = mocks.useQueries.mock.calls[0]?.[0];

    rerender();

    expect(mocks.useQueries.mock.calls[1]?.[0]).toBe(initialQueries);
  });
});
