import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AdminDashboard from './page';

const mocks = vi.hoisted(() => ({ loading: false, appInfo: {} as any }));
vi.mock('@/modules/app/useAppInfo', () => ({
  useAppInfo: () => ({ isLoading: mocks.loading, appInfo: mocks.appInfo }),
}));
vi.mock('@/modules/auth/AuthProvider', () => ({
  useAuthState: () => ({ state: 'authenticated' }),
}));
vi.mock('@/application/auth', () => ({
  useHasPermission: () => true,
  SYSTEM_ADMIN_ACCESS_PERMISSION: 'system_admin:access',
}));

const makeInfo = (
  status = 'unconfigured',
  activeProvider: string | null = null,
  killSwitchOn = false
) => ({
  version: '1.0.0',
  googleAuthAvailable: true,
  googleAuthDetails: {
    isConfiguredInDatabase: true,
    isEnabled: true,
    hasClientId: true,
    hasClientSecret: true,
  },
  paymentsAvailable: status === 'enabled',
  paymentsDetails: { status, killSwitchOn },
  activeProvider,
  providers: { polar: { status: 'enabled' }, stripe: { status: 'unconfigured' } },
});
function values() {
  const card = screen.getByText('Payments', { exact: true }).closest('[data-slot="card"]');
  const row = screen.getByText('Payments:').parentElement;
  return {
    cardValue: card?.querySelector('.text-xl')?.textContent,
    rowValue: row?.lastElementChild?.textContent,
    card,
  };
}
beforeEach(() => {
  mocks.loading = false;
  mocks.appInfo = makeInfo('unconfigured');
});

describe('System admin dashboard payments status', () => {
  it('shows Polar · Enabled in the card and information row', () => {
    mocks.appInfo = makeInfo('enabled', 'polar');
    render(<AdminDashboard />);
    const result = values();
    expect(result.cardValue).toBe('Polar · Enabled');
    expect(result.rowValue).toBe(result.cardValue);
  });
  it('shows Stripe · Unconfigured and the setup description', () => {
    mocks.appInfo = makeInfo('unconfigured', 'stripe');
    render(<AdminDashboard />);
    const result = values();
    expect(result.cardValue).toBe('Stripe · Unconfigured');
    expect(result.rowValue).toBe(result.cardValue);
    expect(result.card).toHaveTextContent('The active provider needs setup');
  });
  it('shows plain Unconfigured when no provider is active', () => {
    mocks.appInfo = makeInfo('unconfigured', null);
    render(<AdminDashboard />);
    const result = values();
    expect(result.cardValue).toBe('Unconfigured');
    expect(result.rowValue).toBe(result.cardValue);
    expect(result.card).toHaveTextContent('No provider is configured');
  });
  it('shows plain Disabled when the deployment kill switch is on', () => {
    mocks.appInfo = makeInfo('disabled', null, true);
    render(<AdminDashboard />);
    const result = values();
    expect(result.cardValue).toBe('Disabled');
    expect(result.rowValue).toBe(result.cardValue);
    expect(result.card).toHaveTextContent('Payments are off in this deployment');
  });
  it('shows a loading placeholder in the card and information row', () => {
    mocks.loading = true;
    render(<AdminDashboard />);
    const result = values();
    expect(result.cardValue).toBe('...');
    expect(result.rowValue).toBe(result.cardValue);
    expect(result.card).toHaveTextContent('Loading...');
  });
});
