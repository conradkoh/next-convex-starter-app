import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SystemAdminLayout from './layout';

const mocks = vi.hoisted(() => ({ setup: null as boolean | null, pathname: '/app/system-admin' }));
vi.mock('@/modules/app/useAppInfo', () => ({ usePaymentsDeploymentOpen: () => mocks.setup }));
vi.mock('@/modules/auth/AuthProvider', () => ({
  useAuthState: () => ({ state: 'authenticated', user: { name: 'Admin' } }),
}));
vi.mock('@/application/auth', () => ({
  RequirePermission: ({ children }: { children: ReactNode }) => <>{children}</>,
  SYSTEM_ADMIN_ACCESS_PERMISSION: 'system_admin:access',
}));
vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
beforeEach(() => {
  mocks.setup = false;
  mocks.pathname = '/app/system-admin';
});

describe('SystemAdminLayout payments navigation', () => {
  it.each([null, false])('hides Payments when setup is %s', (setup) => {
    mocks.setup = setup;
    render(<SystemAdminLayout>body</SystemAdminLayout>);
    expect(screen.queryByRole('link', { name: 'Payments' })).not.toBeInTheDocument();
  });
  it('shows one Payments link when setup is enabled', () => {
    mocks.setup = true;
    render(<SystemAdminLayout>body</SystemAdminLayout>);
    expect(screen.getAllByRole('link', { name: 'Payments' })).toHaveLength(1);
  });
  it('keeps the active label on a direct visit while the link is hidden', () => {
    mocks.pathname = '/app/system-admin/payments';
    render(<SystemAdminLayout>body</SystemAdminLayout>);
    expect(screen.getByText('Payments')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Payments' })).not.toBeInTheDocument();
  });
});
