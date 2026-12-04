import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PaymentsAdminPage from './page';

const mocks = vi.hoisted(() => ({
  loading: false,
  appInfo: { paymentsDetails: { status: 'disabled', killSwitchOn: true } } as unknown,
  query: { config: null, webhookUrl: null } as unknown,
  save: vi.fn(),
  toggle: vi.fn(),
  test: vi.fn(),
  reset: vi.fn(),
}));
const completeConfig = () => ({
  provider: 'polar',
  enabled: false,
  environment: 'sandbox',
  organizationId: 'org-id',
  appOrigin: 'https://example.test',
  productIds: { basic: 'prod-basic', pro: 'prod-pro', business: 'prod-business' },
  hasAccessToken: true,
  hasWebhookSecret: true,
  accessToken: 'fixture-secret',
  webhookSecret: 'fixture-webhook-secret',
  configuredBy: 'user',
  configuredAt: 10,
  revision: 'rev-7',
});
vi.mock('@/modules/app/useAppInfo', () => ({
  useAppInfo: () => ({ isLoading: mocks.loading, appInfo: mocks.appInfo }),
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    system: {
      payments: {
        polar: {
          getConfig: 'getConfig',
          updateConfig: 'updateConfig',
          toggleEnabled: 'toggleEnabled',
          testConfig: 'testConfig',
          resetConfig: 'resetConfig',
        },
      },
    },
  },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => mocks.query,
  useSessionMutation: (ref: string) =>
    ref === 'updateConfig' ? mocks.save : ref === 'toggleEnabled' ? mocks.toggle : mocks.reset,
  useSessionAction: () => mocks.test,
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
beforeEach(() => {
  mocks.loading = false;
  mocks.appInfo = { paymentsDetails: { status: 'disabled', killSwitchOn: true } };
  mocks.query = { config: null, webhookUrl: null };
  mocks.save.mockReset();
  mocks.toggle.mockReset();
  mocks.test.mockReset();
  mocks.reset.mockReset();
});

describe('PaymentsAdminPage', () => {
  it('shows the locked state when the deployment kill switch is on', () => {
    render(<PaymentsAdminPage />);
    expect(screen.getByText('Payments are disabled in this deployment')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to System Admin' })).toHaveAttribute(
      'href',
      '/app/system-admin'
    );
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
    expect(screen.getByRole('switch', { name: 'Payments' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByLabelText('Environment')).toBeInTheDocument();
    expect(screen.getByLabelText('App origin')).toHaveValue('');
    expect(screen.getByLabelText('Organization ID')).toHaveValue('');
    expect(screen.getByLabelText('Access token')).toHaveValue('');
    expect(screen.getByLabelText('Webhook secret')).toHaveValue('');
    expect(screen.getByLabelText('Basic product ID')).toHaveValue('');
    expect(screen.getByLabelText('Pro product ID')).toHaveValue('');
    expect(screen.getByLabelText('Business product ID')).toHaveValue('');
    expect(screen.getByLabelText('Webhook URL')).toHaveValue(
      'Available after the deployment URL is set'
    );
    expect(screen.queryByRole('button', { name: 'Reset Configuration' })).not.toBeInTheDocument();
  });
  it('shows saved secrets as bullets and never exposes a saved value', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = {
      webhookUrl: 'https://example.test/webhooks/polar',
      config: {
        provider: 'polar',
        enabled: true,
        environment: 'sandbox',
        organizationId: 'org',
        appOrigin: 'https://example.test',
        productIds: { basic: 'a', pro: 'b', business: 'c' },
        hasAccessToken: true,
        hasWebhookSecret: true,
        configuredBy: 'user',
        configuredAt: 10,
        revision: 'rev',
      },
    };
    render(<PaymentsAdminPage />);
    expect(await screen.findByLabelText('Access token')).toHaveValue('•'.repeat(32));
    expect(document.body).not.toHaveTextContent('fixture-secret');
    expect(document.body).not.toHaveTextContent('fixture-webhook-secret');
    expect(screen.queryAllByDisplayValue('fixture-secret')).toHaveLength(0);
    expect(screen.queryAllByDisplayValue('fixture-webhook-secret')).toHaveLength(0);
  });

  it('labels the configured webhook URL input and copy action', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'unconfigured', killSwitchOn: false } };
    mocks.query = { webhookUrl: 'https://example.test/webhooks/polar', config: null };
    render(<PaymentsAdminPage />);
    expect(await screen.findByRole('textbox', { name: 'Webhook URL' })).toHaveValue(
      'https://example.test/webhooks/polar'
    );
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  });

  it('reports every empty field with accessible errors and does not save', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'unconfigured', killSwitchOn: false } };
    render(<PaymentsAdminPage />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save Configuration' }));
    for (const label of [
      'App origin',
      'Organization ID',
      'Access token',
      'Webhook secret',
      'Basic product ID',
      'Pro product ID',
      'Business product ID',
    ]) {
      expect(screen.getByText(`${label} is required`)).toBeInTheDocument();
      const field = screen.getByLabelText(label);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAttribute('aria-describedby');
    }
    expect(screen.getByLabelText('Environment')).not.toHaveAttribute('aria-invalid', 'true');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('maps backend product validation to one Pro field message', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'unconfigured', killSwitchOn: false } };
    mocks.save.mockRejectedValue({
      data: {
        code: 'INVALID_INPUT',
        message: 'Pro product ID is invalid.',
        details: { field: 'productIds.pro' },
      },
    });
    render(<PaymentsAdminPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('App origin'), 'https://example.test');
    await user.type(screen.getByLabelText('Organization ID'), 'org-id');
    await user.type(screen.getByLabelText('Access token'), 'token');
    await user.type(screen.getByLabelText('Webhook secret'), 'secret');
    await user.type(screen.getByLabelText('Basic product ID'), 'basic');
    await user.type(screen.getByLabelText('Pro product ID'), 'pro');
    await user.type(screen.getByLabelText('Business product ID'), 'business');
    await user.click(screen.getByRole('button', { name: 'Save Configuration' }));
    const pro = screen.getByLabelText('Pro product ID');
    expect(pro).toHaveAttribute('aria-invalid', 'true');
    expect(pro).toHaveAttribute('aria-describedby', 'payments-product-pro-error');
    expect(screen.getByText('Pro product ID is invalid.')).toBeInTheDocument();
    expect(screen.getAllByText('Pro product ID is invalid.')).toHaveLength(1);
    expect(screen.getByText('Could not save configuration')).toBeInTheDocument();
  });

  it('shows stale revision conflict and offers to reload saved values', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: completeConfig() };
    mocks.save.mockRejectedValue({ data: { code: 'CONFLICT', message: 'Conflict', details: {} } });
    render(<PaymentsAdminPage />);
    await waitFor(() => expect(screen.getByLabelText('Organization ID')).toHaveValue('org-id'));
    await userEvent.setup().type(screen.getByLabelText('Organization ID'), '-edited');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save Configuration' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This configuration changed in another session. Reload the saved values before saving again.'
    );
    expect(screen.getByRole('button', { name: 'Reload saved values' })).toBeInTheDocument();
  });

  it('renders test success and failure, then clears each result after editing', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: completeConfig() };
    mocks.test
      .mockResolvedValueOnce({
        success: true,
        message: 'All products are ready.',
        details: { issues: [] },
      })
      .mockResolvedValueOnce({
        success: false,
        message: 'Check these fields.',
        details: { issues: ['Pro product ID: product was not found.'] },
      });
    render(<PaymentsAdminPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByLabelText('Organization ID')).toHaveValue('org-id'));
    await user.click(screen.getByRole('button', { name: 'Test Configuration' }));
    expect(await screen.findByText('Configuration test passed')).toBeInTheDocument();
    expect(screen.getByText('All products are ready.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Organization ID'), '-edited');
    expect(screen.queryByText('Configuration test passed')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Test Configuration' }));
    expect(await screen.findByText('Configuration test failed')).toBeInTheDocument();
    expect(screen.getByText('Pro product ID: product was not found.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Organization ID'), '-again');
    expect(screen.queryByText('Configuration test failed')).not.toBeInTheDocument();
  });

  it('keeps enable disabled for incomplete and dirty drafts, and sends the clean revision', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: { ...completeConfig(), hasAccessToken: false } };
    const incompleteView = render(<PaymentsAdminPage />);
    const toggle = screen.getByRole('switch', { name: 'Payments' });
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    incompleteView.unmount();

    mocks.query = { webhookUrl: null, config: completeConfig() };
    render(<PaymentsAdminPage />);
    const user = userEvent.setup();
    const cleanToggle = screen.getByRole('switch', { name: 'Payments' });
    await waitFor(() => expect(cleanToggle).toBeEnabled());
    await user.type(screen.getByLabelText('Organization ID'), '-dirty');
    expect(cleanToggle).toHaveAttribute('aria-disabled', 'true');
    await user.clear(screen.getByLabelText('Organization ID'));
    await user.type(screen.getByLabelText('Organization ID'), 'org-id');
    expect(cleanToggle).toHaveAttribute('aria-disabled', 'true');
    expect(mocks.toggle).not.toHaveBeenCalled();
  });

  it('toggles a clean complete configuration with its saved revision', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'disabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: completeConfig() };
    render(<PaymentsAdminPage />);
    const toggle = await screen.findByRole('switch', { name: 'Payments' });
    await userEvent.setup().click(toggle);
    await waitFor(() =>
      expect(mocks.toggle).toHaveBeenCalledWith({ enabled: true, expectedRevision: 'rev-7' })
    );
  });

  it('sends one toggle mutation for two rapid activations', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'disabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: completeConfig() };
    mocks.toggle.mockReturnValue(new Promise(() => {}));
    render(<PaymentsAdminPage />);
    const toggle = await screen.findByRole('switch', { name: 'Payments' });
    await waitFor(() => expect(toggle).toBeEnabled());
    act(() => {
      fireEvent.click(toggle);
      fireEvent.click(toggle);
    });
    expect(mocks.toggle).toHaveBeenCalledTimes(1);
  });

  it('cancels reset without changing config, returns focus, and confirms with the revision', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: completeConfig() };
    render(<PaymentsAdminPage />);
    const user = userEvent.setup();
    const resetButton = await screen.findByRole('button', { name: 'Reset Configuration' });
    await user.click(resetButton);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(resetButton).toHaveFocus());
    expect(screen.getByLabelText('Organization ID')).toHaveValue('org-id');
    expect(mocks.reset).not.toHaveBeenCalled();

    await user.click(resetButton);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reset configuration' })
    );
    await waitFor(() => expect(mocks.reset).toHaveBeenCalledWith({ expectedRevision: 'rev-7' }));
  });

  it('keeps saved secrets out of draft payloads and toggles reveal input types', async () => {
    mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
    mocks.query = { webhookUrl: null, config: completeConfig() };
    mocks.test.mockResolvedValue({ success: true, message: 'Ready.', details: { issues: [] } });
    render(<PaymentsAdminPage />);
    const user = userEvent.setup();
    const token = await screen.findByLabelText('Access token');
    expect(token).toHaveValue('•'.repeat(32));
    expect(document.body).not.toHaveTextContent('fixture-secret');
    await user.click(screen.getByRole('button', { name: 'Show access token' }));
    expect(token).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Hide access token' }));
    expect(token).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show webhook secret' }));
    expect(screen.getByLabelText('Webhook secret')).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Test Configuration' }));
    await waitFor(() => expect(mocks.test).toHaveBeenCalled());
    expect(mocks.test.mock.calls[0]?.[0]).toMatchObject({
      accessToken: undefined,
      webhookSecret: undefined,
    });
    expect(JSON.stringify(mocks.test.mock.calls[0]?.[0])).not.toContain('fixture-secret');
    expect(JSON.stringify(mocks.test.mock.calls[0]?.[0])).not.toContain('fixture-webhook-secret');
  });

  it('copies the webhook URL and clears the confirmation after two seconds', async () => {
    vi.useFakeTimers();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    mocks.appInfo = { paymentsDetails: { status: 'unconfigured', killSwitchOn: false } };
    mocks.query = { webhookUrl: 'https://example.test/webhooks/polar', config: null };
    render(<PaymentsAdminPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Webhook URL' }));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('https://example.test/webhooks/polar');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('button', { name: 'Webhook URL' })).toBeInTheDocument();
    vi.useRealTimers();
  });
});
