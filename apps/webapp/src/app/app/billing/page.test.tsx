import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BillingPage from './page';

const mocks = vi.hoisted(() => ({
  available: null as boolean | null,
  auth: undefined as unknown,
  subscription: undefined as unknown,
  checkout: 'none',
  portal: vi.fn(),
  assign: vi.fn(),
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    payments: {
      getCurrentSubscription: 'getCurrentSubscription',
      createCustomerSession: 'createCustomerSession',
    },
  },
}));
vi.mock('convex/react', () => ({ useQueries: () => ({ current: mocks.subscription }) }));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session', vi.fn(), Promise.resolve('session')],
  useSessionAction: () => mocks.portal,
}));
vi.mock('@/modules/app/useAppInfo', () => ({ usePaymentsAvailable: () => mocks.available }));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.auth }));
vi.mock('next/navigation', () => ({
  useSearchParams: () =>
    new URLSearchParams(mocks.checkout === 'returned' ? 'checkout=returned' : ''),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: { href: string; children: ReactNode } & ComponentProps<'a'>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

beforeEach(() => {
  mocks.available = true;
  mocks.auth = { state: 'authenticated', user: { type: 'full' } };
  mocks.subscription = null;
  mocks.checkout = 'none';
  mocks.portal.mockReset();
  mocks.assign.mockReset();
  Object.defineProperty(window, 'location', { value: { assign: mocks.assign }, writable: true });
});
describe('BillingPage', () => {
  it('shows the loading state while availability is unresolved', async () => {
    mocks.available = null;
    mocks.subscription = undefined;
    render(<BillingPage />);
    expect(await screen.findByText('Loading billing')).toBeInTheDocument();
    expect(screen.getByText('Loading billing').parentElement).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the unavailable state without subscription actions', async () => {
    mocks.available = false;
    render(<BillingPage />);
    expect(await screen.findByText('Billing is not available')).toBeInTheDocument();
    expect(
      screen.getByText('Payments are not configured for this deployment.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute('href', '/app');
    expect(screen.queryByRole('button', { name: 'Manage subscription' })).not.toBeInTheDocument();
  });

  it('asks anonymous users to open profile and does not create a customer session', async () => {
    mocks.auth = { state: 'authenticated', user: { type: 'anonymous' } };
    render(<BillingPage />);
    expect(await screen.findByText('A full account is required')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open profile' })).toHaveAttribute(
      'href',
      '/app/profile'
    );
    expect(mocks.portal).not.toHaveBeenCalled();
  });

  it('shows the unauthorized page when the user is logged out', async () => {
    mocks.auth = { state: 'unauthenticated' };
    render(<BillingPage />);
    expect(
      await screen.findByRole('heading', { name: 'Authentication Required' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', '/login');
  });

  it('shows the no-subscription path for a full account', async () => {
    render(<BillingPage />);
    expect(await screen.findByText('No subscription yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/pricing');
  });
  it('shows the returned checkout waiting state until a nonterminal record arrives', async () => {
    mocks.checkout = 'returned';
    const view = render(<BillingPage />);
    expect(await screen.findByRole('status')).toHaveTextContent('Waiting for payment confirmation');
    mocks.subscription = {
      planKey: 'pro',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    view.rerender(<BillingPage />);
    expect(await screen.findByText('Pro')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for payment confirmation')).not.toBeInTheDocument();
  });

  it('shows renewal details for an active subscription', async () => {
    mocks.subscription = {
      planKey: 'basic',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    render(<BillingPage />);
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Next renewal')).toBeInTheDocument();
    expect(screen.getByText('Mar 4, 2027')).toBeInTheDocument();
  });

  it.each([
    ['past_due', 'past_due', 'Past due', null, null],
    ['active', 'paused', 'Paused', null, null],
    ['incomplete', 'incomplete', 'Incomplete', null, null],
    ['canceled', 'canceled', 'Canceled', Date.UTC(2027, 2, 4), 'Access ended'],
  ] as const)(
    'applies the date rule for %s',
    async (status, providerStatus, label, endedAt, dateLabel) => {
      mocks.subscription = {
        planKey: 'basic',
        status,
        providerStatus,
        currentPeriodEnd: Date.UTC(2027, 2, 4),
        endedAt,
        cancelAtPeriodEnd: false,
        canStartCheckout: false,
      };
      render(<BillingPage />);
      expect(await screen.findByText(label)).toBeInTheDocument();
      expect(screen.queryByText('Next renewal')).not.toBeInTheDocument();
      if (dateLabel) {
        expect(screen.getByText(dateLabel)).toBeInTheDocument();
        expect(screen.getByText('Mar 4, 2027')).toBeInTheDocument();
      } else {
        expect(screen.queryByText('Access ends')).not.toBeInTheDocument();
        expect(screen.queryByText('Access ended')).not.toBeInTheDocument();
      }
    }
  );

  it('shows the trial renewal date', async () => {
    mocks.subscription = {
      planKey: 'pro',
      status: 'trialing',
      providerStatus: 'trialing',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    render(<BillingPage />);
    expect(await screen.findByText('Trialing')).toBeInTheDocument();
    expect(screen.getByText('Next renewal')).toBeInTheDocument();
    expect(screen.getByText('Mar 4, 2027')).toBeInTheDocument();
  });

  it('offers a restart link for an expired subscription that can restart checkout', async () => {
    mocks.subscription = {
      planKey: 'pro',
      status: 'expired',
      providerStatus: 'incomplete_expired',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: Date.UTC(2027, 2, 4),
      cancelAtPeriodEnd: false,
      canStartCheckout: true,
    };
    render(<BillingPage />);
    expect(await screen.findByText('Access ended')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a new subscription' })).toHaveAttribute(
      'href',
      '/pricing'
    );
  });

  it('opens the portal once and navigates to its URL', async () => {
    mocks.subscription = {
      planKey: 'basic',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    mocks.portal.mockResolvedValue({ url: 'https://portal.example' });
    render(<BillingPage />);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Manage subscription' }));
    expect(mocks.portal).toHaveBeenCalledTimes(1);
    expect(mocks.assign).toHaveBeenCalledWith('https://portal.example');
  });

  it('locks portal management while the customer session request is pending', async () => {
    mocks.subscription = {
      planKey: 'basic',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    mocks.portal.mockReturnValue(new Promise(() => {}));
    render(<BillingPage />);
    const button = await screen.findByRole('button', { name: 'Manage subscription' });
    await userEvent.setup().click(button);
    const pendingButton = screen.getByRole('button', { name: 'Opening billing…' });
    expect(pendingButton).toBeDisabled();
    await userEvent.setup().click(pendingButton);
    expect(mocks.portal).toHaveBeenCalledTimes(1);
  });

  it('shows unavailable when the backend disables payments before app info updates', async () => {
    mocks.available = true;
    mocks.subscription = Object.assign(new Error('disabled'), {
      data: { code: 'FEATURE_DISABLED', message: 'Payments are disabled.' },
    });
    render(<BillingPage />);
    expect(await screen.findByText('Billing is not available')).toBeInTheDocument();
    expect(
      screen.getByText('Payments are not configured for this deployment.')
    ).toBeInTheDocument();
  });

  it('shows portal failures inline and re-enables the action', async () => {
    mocks.subscription = {
      planKey: 'basic',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    mocks.portal.mockRejectedValue(new Error('private backend detail'));
    render(<BillingPage />);
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Manage subscription' });
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not open billing. Please try again.'
    );
    expect(button).toBeEnabled();
    expect(mocks.portal).toHaveBeenCalledTimes(1);
  });
});
