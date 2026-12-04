import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PaymentsAdminPage from './page';

const mocks = vi.hoisted(() => ({ loading: false, appInfo: { paymentsDetails: { status: 'disabled', killSwitchOn: true } } as unknown, query: { config: null, webhookUrl: null } as unknown, save: vi.fn(), toggle: vi.fn(), test: vi.fn(), reset: vi.fn() }));
vi.mock('@/modules/app/useAppInfo', () => ({ useAppInfo: () => ({ isLoading: mocks.loading, appInfo: mocks.appInfo }) }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({ api: { system: { payments: { polar: { getConfig: 'getConfig', updateConfig: 'updateConfig', toggleEnabled: 'toggleEnabled', testConfig: 'testConfig', resetConfig: 'resetConfig' } } } } }));
vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: () => mocks.query, useSessionMutation: (ref: string) => ref === 'updateConfig' ? mocks.save : ref === 'toggleEnabled' ? mocks.toggle : mocks.reset, useSessionAction: () => mocks.test }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
beforeEach(() => { mocks.loading = false; mocks.appInfo = { paymentsDetails: { status: 'disabled', killSwitchOn: true } }; mocks.query = { config: null, webhookUrl: null }; mocks.save.mockReset(); mocks.toggle.mockReset(); mocks.test.mockReset(); mocks.reset.mockReset(); });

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
  it('shows the configuration form only when setup is enabled', () => {
    mocks.appInfo = { paymentsDetails: { status: 'unconfigured', killSwitchOn: false } };
    render(<PaymentsAdminPage />);
    expect(screen.getByRole('heading', { name: 'Payment Configuration' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Payments' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByLabelText('Environment')).toBeInTheDocument();
    expect(screen.getByLabelText('App origin')).toHaveValue('');
    expect(screen.getByLabelText('Organization ID')).toHaveValue('');
    expect(screen.getByLabelText('Access token')).toHaveValue('');
    expect(screen.getByLabelText('Webhook secret')).toHaveValue('');
    expect(screen.getByLabelText('Basic product ID')).toHaveValue('');
    expect(screen.getByLabelText('Pro product ID')).toHaveValue('');
    expect(screen.getByLabelText('Business product ID')).toHaveValue('');
    expect(screen.getByLabelText('Webhook URL')).toHaveValue('Available after the deployment URL is set');
    expect(screen.queryByRole('button', { name: 'Reset Configuration' })).not.toBeInTheDocument();
  });
  it('shows saved secrets as bullets and never exposes a saved value', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: 'https://example.test/webhooks/polar', config: { provider: 'polar', enabled: true, environment: 'sandbox', organizationId: 'org', appOrigin: 'https://example.test', productIds: { basic: 'a', pro: 'b', business: 'c' }, hasAccessToken: true, hasWebhookSecret: true, configuredBy: 'user', configuredAt: 10, revision: 'rev' } };
    render(<PaymentsAdminPage />);
    expect(await screen.findByLabelText('Access token')).toHaveValue('•'.repeat(32));
    expect(document.body).not.toHaveTextContent('fixture-secret');
  });
});
