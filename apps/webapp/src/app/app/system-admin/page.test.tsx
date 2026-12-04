import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AdminDashboard from './page';

const mocks = vi.hoisted(() => ({
  loading: false,
  status: 'disabled' as 'disabled' | 'unconfigured' | 'enabled',
}));
vi.mock('@/modules/app/useAppInfo', () => ({
  useAppInfo: () => ({
    isLoading: mocks.loading,
    appInfo: {
      version: '1.0.0',
      googleAuthAvailable: true,
      googleAuthDetails: {
        isConfiguredInDatabase: true,
        isEnabled: true,
        hasClientId: true,
        hasClientSecret: true,
      },
      paymentsAvailable: mocks.status === 'enabled',
      paymentsDetails: { status: mocks.status, killSwitchOn: mocks.status === 'disabled' },
    },
  }),
}));
vi.mock('@/modules/auth/AuthProvider', () => ({
  useAuthState: () => ({ state: 'authenticated' }),
}));
vi.mock('@/application/auth', () => ({
  useHasPermission: () => true,
  SYSTEM_ADMIN_ACCESS_PERMISSION: 'system_admin:access',
}));
beforeEach(() => {
  mocks.loading = false;
  mocks.status = 'disabled';
});
describe('System admin dashboard payments status', () => {
  it('shows Disabled in the payments card and information row', () => {
    render(<AdminDashboard />);
    const card = screen.getByText('Payments').closest('[data-slot="card"]');
    const row = screen.getByText('Payments:').parentElement;
    const cardStatus = card?.querySelector('.text-xl')?.textContent;
    const rowStatus = row?.lastElementChild?.textContent;
    expect(cardStatus).toBe('Disabled');
    expect(rowStatus).toBe(cardStatus);
  });
  it.each(['enabled', 'unconfigured'] as const)('maps %s in both dashboard locations', (status) => {
    mocks.status = status;
    render(<AdminDashboard />);
    const label = status === 'enabled' ? 'Enabled' : 'Unconfigured';
    expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(2);
  });
  it('shows a loading placeholder in the Payments card and System Information row', () => {
    mocks.loading = true;
    render(<AdminDashboard />);
    const paymentsRow = screen.getByText('Payments:').parentElement;
    expect(paymentsRow?.lastElementChild).toHaveTextContent('...');
    const paymentsCard = screen
      .getByText('Payments', { exact: true })
      .closest('[data-slot="card"]');
    expect(paymentsCard).toHaveTextContent('...');
    expect(paymentsCard).toHaveTextContent('Loading...');
  });
});
