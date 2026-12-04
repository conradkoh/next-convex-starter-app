import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PaymentsAdminPage from './page';

const refs = {
  getSelection: 'selection.getSelection',
  polarGet: 'polar.getConfig',
  stripeGet: 'stripe.getConfig',
  setActive: 'selection.setActiveProvider',
  polarSave: 'polar.updateConfig',
  polarToggle: 'polar.toggleEnabled',
  polarTest: 'polar.testConfig',
  polarReset: 'polar.resetConfig',
  stripeSave: 'stripe.updateConfig',
  stripeToggle: 'stripe.toggleEnabled',
  stripeTest: 'stripe.testConfig',
  stripeReset: 'stripe.resetConfig',
};
const mocks = vi.hoisted(() => ({
  loading: false,
  appInfo: {} as any,
  fixtures: {} as Record<string, any>,
  calls: {} as Record<string, any>,
}));
vi.mock('@/modules/app/useAppInfo', () => ({
  useAppInfo: () => ({ isLoading: mocks.loading, appInfo: mocks.appInfo }),
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    system: {
      payments: {
        selection: {
          getSelection: 'selection.getSelection',
          setActiveProvider: 'selection.setActiveProvider',
        },
        polar: {
          getConfig: 'polar.getConfig',
          updateConfig: 'polar.updateConfig',
          toggleEnabled: 'polar.toggleEnabled',
          testConfig: 'polar.testConfig',
          resetConfig: 'polar.resetConfig',
        },
        stripe: {
          getConfig: 'stripe.getConfig',
          updateConfig: 'stripe.updateConfig',
          toggleEnabled: 'stripe.toggleEnabled',
          testConfig: 'stripe.testConfig',
          resetConfig: 'stripe.resetConfig',
        },
      },
    },
  },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: string) => {
    mocks.calls.query(ref);
    return mocks.fixtures[ref];
  },
  useSessionMutation: (ref: string) => mocks.calls[ref],
  useSessionAction: (ref: string) => mocks.calls[ref],
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: React.ComponentProps<'a'>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const configFixtures = () => ({
  'polar.getConfig': {
    config: {
      provider: 'polar',
      enabled: true,
      environment: 'sandbox',
      organizationId: 'org',
      appOrigin: 'https://example.test',
      productIds: { basic: 'pb', pro: 'pp', business: 'px' },
      hasAccessToken: true,
      hasWebhookSecret: true,
      configuredAt: 10,
      revision: 'polar-r1',
    },
    webhookUrl: 'https://example.test/webhooks/polar',
  },
  'stripe.getConfig': {
    config: {
      provider: 'stripe',
      enabled: true,
      environment: 'sandbox',
      accountId: 'acct_123',
      appOrigin: 'https://example.test',
      priceIds: { basic: 'sb', pro: 'sp', business: 'sx' },
      hasSecretKey: true,
      hasWebhookSecret: true,
      configuredAt: 10,
      revision: 'stripe-r2',
    },
    webhookUrl: 'https://example.test/webhooks/stripe',
  },
});
const selection = (activeProvider: 'polar' | 'stripe' | null = 'polar') => ({
  activeProvider,
  selectionRevision: 'selection-r3',
  providers: {
    polar: { readiness: 'enabled', configRevision: 'polar-r1', hasNonterminalSubscriptions: true },
    stripe: {
      readiness: 'enabled',
      configRevision: 'stripe-r2',
      hasNonterminalSubscriptions: false,
    },
  },
});
function setup() {
  mocks.fixtures = { 'selection.getSelection': selection(), ...configFixtures() };
  return render(<PaymentsAdminPage />);
}

beforeEach(() => {
  mocks.loading = false;
  mocks.appInfo = { paymentsDetails: { status: 'enabled', killSwitchOn: false } };
  mocks.fixtures = {};
  mocks.calls = Object.fromEntries(
    Object.values(refs)
      .filter((ref) => !ref.endsWith('.getConfig') && ref !== refs.getSelection)
      .map((ref) => [
        ref,
        vi.fn().mockResolvedValue({ success: true, message: 'Saved.', details: { issues: [] } }),
      ])
  );
  mocks.calls.query = vi.fn();
});

describe('PaymentsAdminPage', () => {
  it('keeps payment queries out of the locked state', () => {
    mocks.appInfo = { paymentsDetails: { status: 'disabled', killSwitchOn: true } };
    render(<PaymentsAdminPage />);
    expect(screen.getByText('Payments are disabled in this deployment')).toBeInTheDocument();
    expect(mocks.calls.query).not.toHaveBeenCalledWith(refs.getSelection);
    expect(mocks.calls.query).not.toHaveBeenCalledWith(refs.polarGet);
    expect(mocks.calls.query).not.toHaveBeenCalledWith(refs.stripeGet);
  });

  it('renders both provider sections and their independent forms', async () => {
    setup();
    expect(screen.getByRole('heading', { name: 'Payment Configuration' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Provider sections' })).toHaveTextContent(
      'Active: Polar'
    );
    const polar = screen.getByRole('region', { name: 'Polar' });
    const stripe = screen.getByRole('region', { name: 'Stripe' });
    expect(polar.compareDocumentPosition(stripe) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    expect(within(polar).getByLabelText('Polar access token')).toHaveValue('•'.repeat(32));
    expect(within(stripe).getByLabelText('Stripe secret key')).toHaveValue('•'.repeat(32));
    expect(
      within(stripe).getByText('Detected mode: Sandbox. Test keys do not charge real cards.')
    ).toBeInTheDocument();
  });

  it('locks saved scope fields while each provider is enabled', () => {
    setup();
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    expect(polar.getByLabelText('Polar environment')).toBeDisabled();
    expect(polar.getByLabelText('Polar organization ID')).toBeDisabled();
    expect(
      polar.getByText('Disable Polar before changing the organization ID.')
    ).toBeInTheDocument();
    expect(stripe.getByLabelText('Stripe account ID')).toBeDisabled();
    expect(stripe.getByText('Disable Stripe before changing the account.')).toBeInTheDocument();
  });

  it('shows the incomplete and dirty switch guidance in the matching section', async () => {
    const user = userEvent.setup();
    mocks.fixtures = {
      'selection.getSelection': selection(),
      'polar.getConfig': {
        config: { ...configFixtures()['polar.getConfig'].config, hasAccessToken: false },
        webhookUrl: null,
      },
      'stripe.getConfig': configFixtures()['stripe.getConfig'],
    };
    render(<PaymentsAdminPage />);
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    const toggle = polar.getByRole('switch', { name: 'Polar payments' });
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(
      polar.getByText('Save a complete configuration before enabling payments.')
    ).toBeInTheDocument();
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    await user.type(stripe.getByLabelText('Stripe app origin'), '/draft');
    expect(stripe.getByRole('switch', { name: 'Stripe payments' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(
      stripe.getByText('Save your changes before enabling or disabling payments.')
    ).toBeInTheDocument();
  });

  it('shows test results per provider and clears only the edited section result', async () => {
    const user = userEvent.setup();
    setup();
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    mocks.calls[refs.polarTest].mockResolvedValueOnce({
      success: true,
      message: 'Polar verified.',
      details: { issues: [] },
    });
    mocks.calls[refs.stripeTest].mockResolvedValueOnce({
      success: false,
      message: 'Stripe needs work.',
      details: { issues: ['Account unavailable.', 'Price missing.'] },
    });
    await user.click(polar.getByRole('button', { name: 'Test Polar configuration' }));
    expect(await polar.findByText('Configuration test passed')).toBeInTheDocument();
    await user.click(stripe.getByRole('button', { name: 'Test Stripe configuration' }));
    expect(await stripe.findByText('Configuration test failed')).toBeInTheDocument();
    expect(stripe.getAllByRole('listitem')).toHaveLength(2);
    await user.type(polar.getByLabelText('Polar app origin'), '/edit');
    expect(polar.queryByText('Configuration test passed')).not.toBeInTheDocument();
    expect(stripe.getByText('Configuration test failed')).toBeInTheDocument();
  });

  it('shows readiness and subscriber impact for each scoped provider', () => {
    const current = selection();
    current.providers.stripe.readiness = 'disabled';
    mocks.fixtures = { 'selection.getSelection': current, ...configFixtures() };
    render(<PaymentsAdminPage />);
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    expect(polar.getAllByText('Enabled').length).toBeGreaterThan(0);
    expect(polar.getByText('Has subscribers')).toBeInTheDocument();
    expect(stripe.getAllByText('Disabled').length).toBeGreaterThan(0);
    expect(stripe.queryByText('Has subscribers')).not.toBeInTheDocument();
  });

  it('shows the active-provider and Stripe key change guidance', async () => {
    const user = userEvent.setup();
    const current = selection(null);
    current.providers.stripe.readiness = 'disabled';
    const stripeConfig = configFixtures()['stripe.getConfig'];
    stripeConfig.config.enabled = false;
    mocks.fixtures = {
      'selection.getSelection': current,
      ...configFixtures(),
      'stripe.getConfig': stripeConfig,
    };
    const view = render(<PaymentsAdminPage />);
    expect(screen.getByText('Only an enabled provider can be active.')).toBeInTheDocument();
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    await user.clear(stripe.getByLabelText('Stripe account ID'));
    await user.type(stripe.getByLabelText('Stripe account ID'), 'acct_changed');
    expect(stripe.getByText('Changing the account requires a new secret key.')).toBeInTheDocument();
    stripeConfig.config.enabled = true;
    mocks.fixtures['stripe.getConfig'] = stripeConfig;
    view.rerender(<PaymentsAdminPage />);
    await user.clear(stripe.getByLabelText('Stripe secret key'));
    await user.type(stripe.getByLabelText('Stripe secret key'), 'sk_live_changed');
    expect(
      stripe.getByText('Disable Stripe before switching between test and live mode.')
    ).toBeInTheDocument();
  });

  it('switches the active provider after a confirmed save', async () => {
    const user = userEvent.setup();
    const view = setup();
    await user.click(screen.getByRole('combobox', { name: 'Active provider' }));
    await user.click(await screen.findByRole('option', { name: 'Stripe · Enabled' }));
    expect(mocks.calls[refs.setActive]).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save provider' }));
    const dialog = screen.getByRole('alertdialog');
    expect(
      within(dialog).getByText(/Switch to Stripe for new subscriptions\?/)
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mocks.calls[refs.setActive]).not.toHaveBeenCalled();
    expect(
      await screen.findAllByText('Not saved. The active provider is still Polar.')
    ).not.toHaveLength(0);
    await user.click(screen.getByRole('combobox', { name: 'Active provider' }));
    await user.click(await screen.findByRole('option', { name: 'Stripe · Enabled' }));
    await user.click(screen.getByRole('button', { name: 'Save provider' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Switch to Stripe' })
    );
    await waitFor(() => expect(mocks.calls[refs.setActive]).toHaveBeenCalledTimes(1));
    expect(mocks.calls[refs.setActive]).toHaveBeenCalledWith({
      provider: 'stripe',
      expectedSelectionRevision: 'selection-r3',
      expectedActiveProvider: 'polar',
      expectedTargetRevision: 'stripe-r2',
      confirmed: true,
    });
    expect(await screen.findByText('New checkouts now use Stripe.')).toBeInTheDocument();
    mocks.fixtures['selection.getSelection'] = selection('stripe');
    view.rerender(<PaymentsAdminPage />);
    expect(await screen.findByRole('navigation', { name: 'Provider sections' })).toHaveTextContent(
      'Active: Stripe'
    );
  });

  it('guards the active provider selector and reloads conflicts', async () => {
    const user = userEvent.setup();
    const view = setup();
    expect(screen.getByText('This is the current active provider.')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Active provider' }));
    await user.click(await screen.findByRole('option', { name: 'Stripe · Enabled' }));
    const selectionState = selection();
    selectionState.providers.stripe.readiness = 'disabled';
    mocks.fixtures['selection.getSelection'] = selectionState;
    view.rerender(<PaymentsAdminPage />);
    expect(
      screen.getByText('Stripe must be enabled before it can be the active provider.')
    ).toBeInTheDocument();
    const ready = selection();
    mocks.fixtures['selection.getSelection'] = ready;
    view.rerender(<PaymentsAdminPage />);
    await user.click(screen.getByRole('combobox', { name: 'Active provider' }));
    await user.click(await screen.findByRole('option', { name: 'Stripe · Enabled' }));
    mocks.calls[refs.setActive].mockRejectedValueOnce({
      data: { code: 'CONFLICT', message: 'Conflict', details: {} },
    });
    await user.click(screen.getByRole('button', { name: 'Save provider' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Switch to Stripe' })
    );
    expect(await screen.findByRole('button', { name: 'Reload selection' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload selection' }));
    expect(screen.getByText('This is the current active provider.')).toBeInTheDocument();
    expect(mocks.calls[refs.setActive]).toHaveBeenCalledTimes(1);
    const activeUnready = selection('stripe');
    activeUnready.providers.stripe.readiness = 'disabled';
    mocks.fixtures['selection.getSelection'] = activeUnready;
    view.rerender(<PaymentsAdminPage />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('saves one provider without changing the other draft or calling its mutation', async () => {
    const user = userEvent.setup();
    setup();
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    await user.type(polar.getByLabelText('Polar app origin'), '/draft');
    await user.click(stripe.getByRole('button', { name: 'Save Stripe configuration' }));
    await waitFor(() =>
      expect(mocks.calls[refs.stripeSave]).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'acct_123', expectedRevision: 'stripe-r2' })
      )
    );
    expect(mocks.calls[refs.polarSave]).not.toHaveBeenCalled();
    expect(polar.getByLabelText('Polar app origin')).toHaveValue('https://example.test/draft');
  });

  it('keeps blank secrets out of save payloads', async () => {
    const user = userEvent.setup();
    setup();
    const stripe = within(screen.getByRole('region', { name: 'Stripe' }));
    await user.clear(stripe.getByLabelText('Stripe app origin'));
    await user.type(stripe.getByLabelText('Stripe app origin'), 'https://new.example.test');
    await user.click(stripe.getByRole('button', { name: 'Save Stripe configuration' }));
    await waitFor(() => expect(mocks.calls[refs.stripeSave]).toHaveBeenCalled());
    expect(mocks.calls[refs.stripeSave].mock.calls[0]?.[0]).not.toHaveProperty('secretKey');
    expect(mocks.calls[refs.stripeSave].mock.calls[0]?.[0]).not.toHaveProperty('webhookSecret');
  });

  it('reports every empty Polar field before calling save', async () => {
    const user = userEvent.setup();
    mocks.fixtures = {
      'selection.getSelection': {
        activeProvider: null,
        selectionRevision: null,
        providers: {
          polar: {
            readiness: 'unconfigured',
            configRevision: null,
            hasNonterminalSubscriptions: false,
          },
          stripe: {
            readiness: 'unconfigured',
            configRevision: null,
            hasNonterminalSubscriptions: false,
          },
        },
      },
      'polar.getConfig': { config: null, webhookUrl: null },
      'stripe.getConfig': { config: null, webhookUrl: null },
    };
    render(<PaymentsAdminPage />);
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    await user.click(polar.getByRole('button', { name: 'Save Polar configuration' }));
    for (const label of [
      'Polar app origin',
      'Polar organization ID',
      'Polar access token',
      'Polar webhook secret',
      'Polar Basic product ID',
      'Polar Pro product ID',
      'Polar Business product ID',
    ]) {
      expect(polar.getByText(`${label} is required`)).toBeInTheDocument();
      expect(polar.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true');
    }
    expect(mocks.calls[refs.polarSave]).not.toHaveBeenCalled();
    expect(mocks.calls[refs.stripeSave]).not.toHaveBeenCalled();
  });

  it('maps a Polar backend field error and offers saved-value reload on conflict', async () => {
    const user = userEvent.setup();
    setup();
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    mocks.calls[refs.polarSave].mockRejectedValueOnce({
      data: {
        code: 'INVALID_INPUT',
        message: 'Pro product is invalid.',
        details: { field: 'productIds.pro' },
      },
    });
    await user.type(polar.getByLabelText('Polar app origin'), '/edit');
    await user.click(polar.getByRole('button', { name: 'Save Polar configuration' }));
    const pro = polar.getByLabelText('Polar Pro product ID');
    await waitFor(() => expect(pro).toHaveAttribute('aria-invalid', 'true'));
    expect(polar.getAllByText('Pro product is invalid.')).toHaveLength(1);
    mocks.calls[refs.polarSave].mockRejectedValueOnce({
      data: { code: 'CONFLICT', message: 'Conflict', details: {} },
    });
    await user.click(polar.getByRole('button', { name: 'Save Polar configuration' }));
    expect(
      await polar.findByText(
        'This configuration changed in another session. Reload the saved values before saving again.'
      )
    ).toBeInTheDocument();
    await user.click(polar.getByRole('button', { name: 'Reload saved values' }));
    await waitFor(() =>
      expect(polar.getByLabelText('Polar app origin')).toHaveValue('https://example.test')
    );
  });

  it('confirms Polar disable and reset with the saved revision', async () => {
    const user = userEvent.setup();
    setup();
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    const toggle = polar.getByRole('switch', { name: 'Polar payments' });
    await user.click(toggle);
    const disableDialog = screen.getByRole('alertdialog');
    expect(
      within(disableDialog).getByRole('heading', { name: 'Disable Polar payments?' })
    ).toBeInTheDocument();
    expect(disableDialog).toHaveTextContent(
      'Polar has active subscribers. Their subscription updates and billing portal stop until you enable Polar again.'
    );
    expect(disableDialog).toHaveTextContent(
      'Polar is the active provider, so pricing and new checkouts become unavailable.'
    );
    await user.click(within(disableDialog).getByRole('button', { name: 'Disable Polar' }));
    await waitFor(() =>
      expect(mocks.calls[refs.polarToggle]).toHaveBeenCalledWith({
        enabled: false,
        expectedRevision: 'polar-r1',
      })
    );
    expect(mocks.calls[refs.stripeToggle]).not.toHaveBeenCalled();

    const resetButton = polar.getByRole('button', { name: 'Reset Polar configuration' });
    await user.click(resetButton);
    const resetDialog = screen.getByRole('alertdialog');
    expect(
      within(resetDialog).getByRole('heading', { name: 'Reset Polar configuration?' })
    ).toBeInTheDocument();
    expect(resetDialog).toHaveTextContent('This removes the saved Polar values');
    await user.click(within(resetDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(resetButton).toHaveFocus());
    expect(mocks.calls[refs.polarReset]).not.toHaveBeenCalled();
    await user.click(resetButton);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Reset Polar configuration',
      })
    );
    await waitFor(() =>
      expect(mocks.calls[refs.polarReset]).toHaveBeenCalledWith({ expectedRevision: 'polar-r1' })
    );
    expect(mocks.calls[refs.stripeReset]).not.toHaveBeenCalled();
  });

  it('copies the provider-qualified webhook URL', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    setup();
    const polar = within(screen.getByRole('region', { name: 'Polar' }));
    expect(polar.getByRole('textbox', { name: 'Polar webhook URL' })).toHaveValue(
      'https://example.test/webhooks/polar'
    );
    await userEvent.setup().click(polar.getByRole('button', { name: 'Copy Polar webhook URL' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('https://example.test/webhooks/polar')
    );
    expect(polar.getByRole('button', { name: 'Copy Polar webhook URL copied' })).toHaveTextContent(
      'Copied'
    );
  });
});
