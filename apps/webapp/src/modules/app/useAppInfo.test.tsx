import { render, renderHook } from '@testing-library/react';
import { api } from '@workspace/backend/convex/_generated/api';
import { describe, expect, it, vi } from 'vitest';

import { AppInfoContext, AppInfoProvider } from './AppInfoProvider';
import { usePaymentsAvailable, usePaymentsDeploymentOpen } from './useAppInfo';

const mocks = vi.hoisted(() => ({ useQuery: vi.fn(() => undefined) }));
vi.mock('convex/react', () => ({ useQuery: mocks.useQuery }));

const base = {
  version: '1',
  googleAuthAvailable: false,
  googleAuthDetails: {
    isConfiguredInDatabase: false,
    isEnabled: false,
    hasClientId: false,
    hasClientSecret: false,
  },
  paymentsAvailable: false,
};
const context = (appInfo: any, isLoading = false) => ({
  appInfo,
  isLoading,
  error: null,
  refetch: () => {},
});
const wrapper =
  (value: ReturnType<typeof context>) =>
  ({ children }: { children: React.ReactNode }) => (
    <AppInfoContext.Provider value={value as never}>{children}</AppInfoContext.Provider>
  );

describe('usePaymentsDeploymentOpen', () => {
  it('returns null while loading', () => {
    expect(
      renderHook(() => usePaymentsDeploymentOpen(), { wrapper: wrapper(context(null, true)) })
        .result.current
    ).toBeNull();
  });
  it('returns null without app info', () => {
    expect(
      renderHook(() => usePaymentsDeploymentOpen(), { wrapper: wrapper(context(null)) }).result
        .current
    ).toBeNull();
  });
  it('keeps payments locked when details are missing', () => {
    expect(
      renderHook(() => usePaymentsDeploymentOpen(), { wrapper: wrapper(context(base)) }).result
        .current
    ).toBe(false);
  });
  it('returns false when the kill switch is on', () => {
    const appInfo = { ...base, paymentsDetails: { killSwitchOn: true } };
    expect(
      renderHook(() => usePaymentsDeploymentOpen(), { wrapper: wrapper(context(appInfo)) }).result
        .current
    ).toBe(false);
  });
  it('returns true when the kill switch is off even when checkout is unavailable', () => {
    const appInfo = { ...base, paymentsDetails: { killSwitchOn: false } };
    expect(
      renderHook(() => usePaymentsDeploymentOpen(), { wrapper: wrapper(context(appInfo)) }).result
        .current
    ).toBe(true);
  });
  it('keeps checkout readiness independent of the kill switch', () => {
    const appInfo = { ...base, paymentsAvailable: true, paymentsDetails: { killSwitchOn: true } };
    expect(
      renderHook(() => usePaymentsAvailable(), { wrapper: wrapper(context(appInfo)) }).result
        .current
    ).toBe(true);
  });
});

describe('AppInfoProvider', () => {
  it('requests provider details in the shared app info query', () => {
    render(
      <AppInfoProvider>
        <span>child</span>
      </AppInfoProvider>
    );
    expect(mocks.useQuery).toHaveBeenCalledWith(api.appinfo.get, { includeProviderDetails: true });
  });
});
