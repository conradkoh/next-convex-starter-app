import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PricingPage from './page';

const mocks = vi.hoisted(() => ({
  appLoading: false,
  available: true as boolean | null,
  deploymentOpen: true as boolean | null,
  auth: undefined as unknown,
  billingState: undefined as unknown,
  checkout: vi.fn(),
  assign: vi.fn(),
  disableLogin: false,
  googleAuthAvailable: true,
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { payments: { createCheckout: 'createCheckout' } },
}));
vi.mock('convex-helpers/react/sessions', () => ({ useSessionAction: () => mocks.checkout }));
vi.mock('@/modules/app/useAppInfo', () => ({
  useAppInfo: () => ({ isLoading: mocks.appLoading }),
  usePaymentsAvailable: () => mocks.available,
  usePaymentsDeploymentOpen: () => mocks.deploymentOpen,
  useGoogleAuthAvailable: () => mocks.googleAuthAvailable,
}));
vi.mock('@/modules/payments/useCurrentSubscription', () => ({
  useBillingSubscriptions: () => mocks.billingState,
}));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.auth }));
vi.mock('@workspace/backend/config/featureFlags', () => ({
  featureFlags: {
    get disableLogin() {
      return mocks.disableLogin;
    },
  },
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

const card = (
  provider: 'polar' | 'stripe',
  planKey: 'basic' | 'pro' | 'business',
  status = 'active',
  canStartCheckout = false
) => ({
  provider,
  environment: 'production' as const,
  subscriptionRef: `${provider}-${planKey}`,
  manageAvailable: true,
  planKey,
  status,
  providerStatus: status,
  currentPeriodEnd: Date.UTC(2027, 2, 4),
  endedAt: null,
  cancelAtPeriodEnd: false,
  canStartCheckout,
});
function ready(
  cards: ReturnType<typeof card>[] = [],
  hasBlockingSubscription = cards.some((item) => !item.canStartCheckout)
) {
  mocks.billingState = { status: 'ready', billing: { cards, hasBlockingSubscription } };
}
function main() {
  return within(screen.getByRole('main'));
}

beforeEach(() => {
  mocks.appLoading = false;
  mocks.available = true;
  mocks.deploymentOpen = true;
  mocks.auth = { state: 'authenticated', user: { type: 'full' } };
  ready([]);
  mocks.checkout.mockReset();
  mocks.assign.mockReset();
  mocks.disableLogin = false;
  mocks.googleAuthAvailable = true;
  Object.defineProperty(window, 'location', { value: { assign: mocks.assign }, writable: true });
});

describe('PricingPage', () => {
  it('shows the closed unavailable state with neutral copy', () => {
    mocks.deploymentOpen = false;
    mocks.available = false;
    render(<PricingPage />);
    expect(screen.getByRole('heading', { name: 'Plans are not available' })).toBeInTheDocument();
    expect(
      screen.getByText('Subscriptions are not available in this deployment.')
    ).toBeInTheDocument();
    expect(screen.queryByText('$10')).not.toBeInTheDocument();
  });

  it('renders plans and redirects once after checkout', async () => {
    mocks.checkout.mockResolvedValue({ url: 'https://checkout.example' });
    render(<PricingPage />);
    expect(screen.getByRole('button', { name: 'Subscribe to Basic' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Pro' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Business' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Pro' }));
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(mocks.checkout).toHaveBeenCalledWith({ planKey: 'pro' });
    expect(mocks.assign).toHaveBeenCalledWith('https://checkout.example');
  });

  it('shows guest sign-in links without querying subscriptions', () => {
    mocks.auth = { state: 'unauthenticated' };
    render(<PricingPage />);
    expect(screen.getAllByRole('link', { name: 'Sign in to subscribe' })).toHaveLength(3);
  });

  it('shows the anonymous full-account prompt and profile links', () => {
    mocks.auth = { state: 'authenticated', user: { type: 'anonymous' } };
    render(<PricingPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('Subscriptions need a full account.');
    expect(screen.getAllByRole('link', { name: 'Use a full account' })).toHaveLength(3);
  });

  it('shows the profile path when Google account upgrades are unavailable', () => {
    mocks.googleAuthAvailable = false;
    mocks.auth = { state: 'authenticated', user: { type: 'anonymous' } };
    render(<PricingPage />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Account upgrades are not available right now'
    );
    expect(screen.getAllByRole('link', { name: 'Open profile' })).toHaveLength(3);
  });

  it('hides checkout controls when login is disabled', () => {
    mocks.disableLogin = true;
    mocks.auth = { state: 'unauthenticated' };
    render(<PricingPage />);
    expect(screen.getAllByText('Sign-in is unavailable')).toHaveLength(3);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sign-in is unavailable. You cannot start a subscription right now.'
    );
  });

  it('shows checkout failures inline and re-enables every plan', async () => {
    mocks.checkout.mockRejectedValue(new Error('private backend detail'));
    render(<PricingPage />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Basic' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Checkout could not start. Please try again.'
    );
    expect(screen.getByRole('button', { name: 'Subscribe to Basic' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Subscribe to Pro' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Subscribe to Business' })).toBeEnabled();
  });

  it('shows checkout_in_progress copy without a provider or link', async () => {
    mocks.checkout.mockRejectedValue({
      data: { code: 'CONFLICT', message: 'Conflict', details: { reason: 'checkout_in_progress' } },
    });
    render(<PricingPage />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Pro' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A checkout is already in progress. Complete it or wait for it to expire before starting another.'
    );
    expect(screen.queryByRole('link', { name: 'Manage billing' })).not.toBeInTheDocument();
  });

  it('offers Manage billing for an existing-subscription conflict', async () => {
    mocks.checkout.mockRejectedValue({
      data: { code: 'CONFLICT', message: 'Conflict', details: { reason: 'existing_subscription' } },
    });
    render(<PricingPage />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Pro' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You already have a subscription. Manage it from billing.'
    );
    expect(screen.getByRole('link', { name: 'Manage billing' })).toHaveAttribute(
      'href',
      '/app/billing'
    );
  });

  it('starts only one checkout during rapid pointer and keyboard activation', () => {
    let resolveCheckout!: (value: { url: string }) => void;
    mocks.checkout.mockReturnValue(
      new Promise((resolve) => {
        resolveCheckout = resolve;
      })
    );
    render(<PricingPage />);
    const button = screen.getByRole('button', { name: 'Subscribe to Pro' });
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Subscribe to Basic' })).toBeDisabled();
    resolveCheckout({ url: 'https://checkout.example' });
  });

  it('uses Manage actions for every plan with two blocking provider subscriptions', () => {
    ready([card('polar', 'pro'), card('stripe', 'basic')], true);
    render(<PricingPage />);
    expect(screen.getAllByRole('link', { name: 'Manage subscription' })).toHaveLength(3);
    expect(screen.queryByRole('link', { name: 'Manage billing' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Current plan')).toHaveLength(2);
  });

  it('marks one matching plan current and offers Manage billing for that plan', () => {
    ready([card('stripe', 'pro')], true);
    render(<PricingPage />);
    expect(screen.getByText('Current plan')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage billing' })).toHaveAttribute(
      'href',
      '/app/billing'
    );
    expect(screen.getAllByRole('link', { name: 'Manage subscription' })).toHaveLength(2);
  });

  it('shows the attention notice for a non-active blocking subscription', () => {
    ready([card('polar', 'basic', 'past_due')], true);
    render(<PricingPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('Your subscription needs attention.');
    expect(screen.getByRole('link', { name: 'Open billing' })).toHaveAttribute(
      'href',
      '/app/billing'
    );
  });

  it('shows View billing only when unavailable and cards exist', () => {
    mocks.available = false;
    ready([card('stripe', 'pro')], true);
    render(<PricingPage />);
    expect(screen.getByRole('link', { name: 'View billing' })).toHaveAttribute(
      'href',
      '/app/billing'
    );
    expect(screen.getByText('New subscriptions are not available right now.')).toBeInTheDocument();
    expect(screen.queryByText('$10')).not.toBeInTheDocument();
  });

  it('omits View billing when unavailable without cards or for guests', () => {
    mocks.available = false;
    render(<PricingPage />);
    expect(screen.queryByRole('link', { name: 'View billing' })).not.toBeInTheDocument();
    mocks.auth = { state: 'unauthenticated' };
    ready([]);
    const view = render(<PricingPage />);
    expect(
      within(view.container).queryByRole('link', { name: 'View billing' })
    ).not.toBeInTheDocument();
  });

  it.each(['loading', 'available', 'unavailable', 'pending', 'error'] as const)(
    'never names a provider in %s state',
    async (state) => {
      if (state === 'loading') {
        mocks.appLoading = true;
        mocks.available = null;
        mocks.billingState = { status: 'loading' };
      }
      if (state === 'unavailable') mocks.available = false;
      if (state === 'pending') mocks.checkout.mockReturnValue(new Promise(() => {}));
      if (state === 'error') mocks.checkout.mockRejectedValue(new Error('private'));
      render(<PricingPage />);
      if (state === 'pending' || state === 'error') {
        await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Basic' }));
        if (state === 'error') await screen.findByRole('alert');
      }
      expect(main().queryByText(/Polar|Stripe/)).toBeNull();
    }
  );
});
