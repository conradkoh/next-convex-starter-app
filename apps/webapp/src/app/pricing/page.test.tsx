import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PricingPage from './page';

const mocks = vi.hoisted(() => ({
  appLoading: true,
  available: null as boolean | null,
  auth: undefined as unknown,
  subscription: undefined as unknown,
  checkout: vi.fn(),
  assign: vi.fn(),
  queryMap: {} as Record<string, unknown>,
  disableLogin: false,
  googleAuthAvailable: true,
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    payments: {
      getCurrentSubscription: 'payments:getCurrentSubscription',
      createCheckout: 'payments:createCheckout',
    },
  },
}));
vi.mock('convex/react', () => ({
  useQueries: (queries: Record<string, unknown>) => {
    mocks.queryMap = queries;
    return { current: mocks.subscription };
  },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-id', vi.fn(), Promise.resolve('session-id')],
  useSessionAction: () => mocks.checkout,
}));
vi.mock('@/modules/app/useAppInfo', () => ({
  useAppInfo: () => ({ isLoading: mocks.appLoading }),
  usePaymentsAvailable: () => mocks.available,
  useGoogleAuthAvailable: () => mocks.googleAuthAvailable,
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

beforeEach(() => {
  mocks.appLoading = true;
  mocks.available = null;
  mocks.auth = undefined;
  mocks.subscription = undefined;
  mocks.checkout.mockReset();
  mocks.assign.mockReset();
  mocks.queryMap = {};
  mocks.disableLogin = false;
  mocks.googleAuthAvailable = true;
  Object.defineProperty(window, 'location', { value: { assign: mocks.assign }, writable: true });
});

describe('PricingPage', () => {
  it('shows only the unavailable state and skips the subscription query', () => {
    mocks.appLoading = false;
    mocks.available = false;
    mocks.auth = { state: 'unauthenticated' };
    render(<PricingPage />);
    expect(screen.getByRole('heading', { name: 'Plans are not available' })).toBeInTheDocument();
    expect(screen.queryByText('$10')).not.toBeInTheDocument();
    expect(mocks.queryMap).toEqual({});
  });

  it('renders plans after loading and redirects once after checkout', async () => {
    const view = render(<PricingPage />);
    expect(screen.getAllByLabelText('Loading plans')[0]).toBeInTheDocument();
    expect(mocks.queryMap).toEqual({});
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'full' } };
    mocks.subscription = null;
    mocks.checkout.mockResolvedValue({ url: 'https://checkout.example' });
    view.rerender(<PricingPage />);
    expect(screen.getByRole('button', { name: 'Subscribe to Basic' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Pro' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Business' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Pro' }));
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(mocks.checkout).toHaveBeenCalledWith({ planKey: 'pro' });
    expect(mocks.assign).toHaveBeenCalledWith('https://checkout.example');
  });

  it('shows the guest sign-in links without a checkout query', () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'unauthenticated' };
    mocks.subscription = null;
    render(<PricingPage />);
    expect(screen.getAllByRole('link', { name: 'Sign in to subscribe' })).toHaveLength(3);
    expect(screen.getAllByRole('link', { name: 'Sign in to subscribe' })[0]).toHaveAttribute(
      'href',
      '/login?returnTo=/pricing'
    );
    expect(mocks.queryMap).toEqual({});
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  it('shows the anonymous full-account prompt and profile links', () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'anonymous' } };
    mocks.subscription = null;
    render(<PricingPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('Subscriptions need a full account.');
    expect(screen.getAllByRole('link', { name: 'Use a full account' })).toHaveLength(3);
    expect(mocks.queryMap).toEqual({});
  });

  it('shows the profile path when Google account upgrades are unavailable', () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.googleAuthAvailable = false;
    mocks.auth = { state: 'authenticated', user: { type: 'anonymous' } };
    mocks.subscription = null;
    render(<PricingPage />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Account upgrades are not available right now'
    );
    expect(screen.getAllByRole('link', { name: 'Open profile' })).toHaveLength(3);
  });

  it('hides checkout controls when login is disabled', () => {
    mocks.disableLogin = true;
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'unauthenticated' };
    mocks.subscription = null;
    render(<PricingPage />);
    expect(screen.getAllByText('Sign-in is unavailable')).toHaveLength(3);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sign-in is unavailable. You cannot start a subscription right now.'
    );
    expect(screen.queryByRole('link', { name: 'Sign in to subscribe' })).not.toBeInTheDocument();
  });

  it('shows checkout failures inline and re-enables every plan', async () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'full' } };
    mocks.subscription = null;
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

  it('offers Manage billing for an existing-subscription conflict', async () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'full' } };
    mocks.subscription = null;
    mocks.checkout.mockRejectedValue({
      data: { code: 'CONFLICT', message: 'Conflict', details: { reason: 'existing_subscription' } },
    });
    render(<PricingPage />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Subscribe to Pro' }));
    const link = await screen.findByRole('link', { name: 'Manage billing' });
    expect(link).toHaveAttribute('href', '/app/billing');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('starts only one checkout during rapid pointer and keyboard activation', async () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'full' } };
    mocks.subscription = null;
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

  it('marks the matching card current and sends every card to billing', () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'full' } };
    mocks.subscription = {
      planKey: 'pro',
      status: 'active',
      providerStatus: 'active',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    render(<PricingPage />);
    expect(screen.getByText('Current plan')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage billing' })).toHaveAttribute(
      'href',
      '/app/billing'
    );
    expect(screen.getAllByRole('link', { name: 'Manage subscription' })).toHaveLength(2);
    expect(
      screen
        .getAllByRole('link', { name: 'Manage subscription' })
        .every((link) => link.getAttribute('href') === '/app/billing')
    ).toBe(true);
  });

  it('shows the attention notice for a non-active nonterminal subscription', () => {
    mocks.appLoading = false;
    mocks.available = true;
    mocks.auth = { state: 'authenticated', user: { type: 'full' } };
    mocks.subscription = {
      planKey: 'basic',
      status: 'past_due',
      providerStatus: 'past_due',
      currentPeriodEnd: Date.UTC(2027, 2, 4),
      endedAt: null,
      cancelAtPeriodEnd: false,
      canStartCheckout: false,
    };
    render(<PricingPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('Your subscription needs attention.');
    expect(screen.getByRole('link', { name: 'Open billing' })).toHaveAttribute(
      'href',
      '/app/billing'
    );
  });
});
