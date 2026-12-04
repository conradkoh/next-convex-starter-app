import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PaymentsAdminPage from './page';

const mocks = vi.hoisted(() => ({ loading: false, appInfo: { paymentsDetails: { status: 'disabled', killSwitchOn: true } } as unknown }));
vi.mock('@/modules/app/useAppInfo', () => ({ useAppInfo: () => ({ isLoading: mocks.loading, appInfo: mocks.appInfo }) }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({ api: { system: { payments: { polar: { getConfig: 'getConfig', updateConfig: 'updateConfig', toggleEnabled: 'toggleEnabled', testConfig: 'testConfig', resetConfig: 'resetConfig' } } } } }));
vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn(), useSessionMutation: vi.fn(), useSessionAction: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
beforeEach(() => { mocks.loading = false; mocks.appInfo = { paymentsDetails: { status: 'disabled', killSwitchOn: true } }; });

describe('PaymentsAdminPage', () => {
  it('shows the locked state when the deployment kill switch is on', () => {
    render(<PaymentsAdminPage />);
    expect(screen.getByText('Payments are disabled in this deployment')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to System Admin' })).toHaveAttribute('href', '/app/system-admin');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
  it('treats missing payment details as locked', () => {
    mocks.appInfo = {};
    render(<PaymentsAdminPage />);
    expect(screen.getByText('Payments are disabled in this deployment')).toBeInTheDocument();
  });
});
