import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BillingPage from './page';

const mocks = vi.hoisted(() => ({
  available: true as boolean | null,
  deploymentOpen: true as boolean | null,
  auth: undefined as unknown,
  billingState: undefined as unknown,
  checkout: 'none',
  portal: vi.fn(),
  assign: vi.fn(),
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { payments: { createCustomerSession: 'createCustomerSession' } },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionAction: () => mocks.portal,
}));
vi.mock('@/modules/app/useAppInfo', () => ({
  usePaymentsAvailable: () => mocks.available,
  usePaymentsDeploymentOpen: () => mocks.deploymentOpen,
}));
vi.mock('@/modules/payments/useCurrentSubscription', () => ({
  useBillingSubscriptions: () => mocks.billingState,
}));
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

const active = (
  provider: 'polar' | 'stripe',
  subscriptionRef: string,
  environment: 'sandbox' | 'production' = 'production'
) => ({
  provider,
  environment,
  subscriptionRef,
  manageAvailable: true,
  planKey: 'pro' as const,
  status: 'active' as const,
  providerStatus: 'active' as const,
  currentPeriodEnd: Date.UTC(2027, 2, 4),
  endedAt: null,
  cancelAtPeriodEnd: false,
  canStartCheckout: false,
});
function ready(
  cards: unknown[] = [],
  hasBlockingSubscription = cards.some(
    (card) => !(card as { canStartCheckout: boolean }).canStartCheckout
  )
) {
  mocks.billingState = { status: 'ready', billing: { cards, hasBlockingSubscription } };
}

beforeEach(() => {
  mocks.available = true;
  mocks.deploymentOpen = true;
  mocks.auth = { state: 'authenticated', user: { type: 'full' } };
  ready([]);
  mocks.checkout = 'none';
  mocks.portal.mockReset();
  mocks.assign.mockReset();
  Object.defineProperty(window, 'location', { value: { assign: mocks.assign }, writable: true });
});

describe('BillingPage', () => {
  it('shows loading while the billing hook loads', () => {
    mocks.billingState = { status: 'loading' };
    render(<BillingPage />);
    expect(screen.getByText('Loading billing')).toBeInTheDocument();
  });

  it('shows unavailable when deployment is closed', () => {
    mocks.deploymentOpen = false;
    mocks.billingState = { status: 'unavailable' };
    render(<BillingPage />);
    expect(screen.getByText('Billing is not available')).toBeInTheDocument();
    expect(
      screen.getByText('Payments are not configured for this deployment.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute('href', '/app');
  });

  it('shows the unauthorized page when the user is logged out', () => {
    mocks.auth = { state: 'unauthenticated' };
    render(<BillingPage />);
    expect(screen.getByRole('heading', { name: 'Authentication Required' })).toBeInTheDocument();
  });

  it('keeps anonymous users in the adoption empty state', () => {
    mocks.auth = { state: 'authenticated', user: { type: 'anonymous' } };
    render(<BillingPage />);
    expect(screen.getByText('A full account is required')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open profile' })).toHaveAttribute(
      'href',
      '/app/profile'
    );
    expect(mocks.portal).not.toHaveBeenCalled();
  });

  it('shows the no-subscription path for a full account', () => {
    render(<BillingPage />);
    expect(screen.getByText('No subscription yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/pricing');
  });

  it('shows the unavailable empty state when checkout is unready', () => {
    mocks.available = false;
    render(<BillingPage />);
    expect(
      screen.getByText(
        'You have no subscriptions, and new subscriptions are not available right now.'
      )
    ).toBeInTheDocument();
  });

  it('renders cards in server order with per-provider labels and sandbox badge', () => {
    ready([active('stripe', 'stripe-ref', 'sandbox'), active('polar', 'polar-ref')]);
    render(<BillingPage />);
    const list = screen.getByRole('list', { name: 'Your subscriptions' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Stripe subscription');
    expect(items[0]).toHaveTextContent('Sandbox');
    expect(items[1]).toHaveTextContent('Polar subscription');
    expect(items[1]).not.toHaveTextContent('Sandbox');
    expect(
      within(items[0]).getByRole('button', { name: 'Manage Stripe subscription' })
    ).toBeInTheDocument();
    expect(
      within(items[1]).getByRole('button', { name: 'Manage Polar subscription' })
    ).toBeInTheDocument();
  });

  it('manages the selected second card by its subscription reference', async () => {
    ready([active('polar', 'polar-ref'), active('stripe', 'stripe-ref')]);
    mocks.portal.mockResolvedValue({ url: 'https://portal.example' });
    render(<BillingPage />);
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Manage Stripe subscription' }));
    expect(mocks.portal).toHaveBeenCalledTimes(1);
    expect(mocks.portal).toHaveBeenCalledWith({ subscriptionRef: 'stripe-ref' });
    expect(mocks.assign).toHaveBeenCalledWith('https://portal.example');
  });

  it('shows pending state only on the initiating card and disables all Manage actions', async () => {
    ready([active('polar', 'polar-ref'), active('stripe', 'stripe-ref')]);
    mocks.portal.mockReturnValue(new Promise(() => {}));
    render(<BillingPage />);
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Manage Stripe subscription' }));
    const items = within(screen.getByRole('list', { name: 'Your subscriptions' })).getAllByRole(
      'listitem'
    );
    expect(
      within(items[0]).getByRole('button', { name: 'Manage Polar subscription' })
    ).toBeDisabled();
    const pendingButton = within(items[1]).getByRole('button', {
      name: 'Manage Stripe subscription',
    });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveTextContent('Opening billing…');
    expect(pendingButton.querySelector('svg')).toHaveClass('animate-spin');
  });

  it('shows portal failure only in the initiating card and re-enables its action', async () => {
    ready([active('polar', 'polar-ref'), active('stripe', 'stripe-ref')]);
    mocks.portal.mockRejectedValue(new Error('private backend detail'));
    render(<BillingPage />);
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Manage Stripe subscription' }));
    const items = within(screen.getByRole('list', { name: 'Your subscriptions' })).getAllByRole(
      'listitem'
    );
    expect(await within(items[1]).findByRole('alert')).toHaveTextContent(
      'Could not open billing. Please try again.'
    );
    expect(within(items[0]).queryByRole('alert')).not.toBeInTheDocument();
    expect(
      within(items[1]).getByRole('button', { name: 'Manage Stripe subscription' })
    ).toBeEnabled();
  });

  it('shows the exact disabled management reason and keeps the card', () => {
    ready([{ ...active('polar', 'polar-ref'), manageAvailable: false }]);
    render(<BillingPage />);
    expect(screen.getByRole('button', { name: 'Manage Polar subscription' })).toBeDisabled();
    expect(
      screen.getByText(
        'Billing management for this subscription is unavailable because Polar is not enabled. Ask a system administrator to enable Polar.'
      )
    ).toBeInTheDocument();
  });

  it('shows cards while checkout is unready and hides the restart link', () => {
    mocks.available = false;
    ready([active('stripe', 'stripe-ref')]);
    render(<BillingPage />);
    expect(screen.getByText('Stripe subscription')).toBeInTheDocument();
  });

  it('shows the neutral waiting notice with cards and hides it when a blocking row exists', () => {
    mocks.checkout = 'returned';
    ready([active('stripe', 'stripe-ref')], false);
    const view = render(<BillingPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for payment confirmation');
    expect(
      screen.getByText(
        'Your payment provider is confirming your subscription. This page updates automatically.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View plans' })).toBeInTheDocument();
    ready([active('stripe', 'stripe-ref')], true);
    view.rerender(<BillingPage />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows Start a new subscription only when history is nonblocking and checkout is ready', () => {
    ready(
      [
        {
          ...active('polar', 'polar-ref'),
          status: 'expired',
          providerStatus: 'incomplete_expired',
          canStartCheckout: true,
        },
      ],
      false
    );
    render(<BillingPage />);
    expect(screen.getByRole('link', { name: 'Start a new subscription' })).toHaveAttribute(
      'href',
      '/pricing'
    );
  });

  it('names the owner in provider-specific notes', () => {
    ready([{ ...active('stripe', 'stripe-ref'), status: 'past_due', providerStatus: 'past_due' }]);
    render(<BillingPage />);
    expect(
      screen.getByText(
        'Stripe could not collect the latest payment. Update your payment method in billing to keep access.'
      )
    ).toBeInTheDocument();
  });
});
