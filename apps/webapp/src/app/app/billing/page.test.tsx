import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BillingPage from './page';

const mocks = vi.hoisted(() => ({ available: null as boolean | null, auth: undefined as unknown, subscription: undefined as unknown, checkout: 'none', portal: vi.fn(), assign: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({ api: { payments: { getCurrentSubscription: 'getCurrentSubscription', createCustomerSession: 'createCustomerSession' } } }));
vi.mock('convex/react', () => ({ useQueries: () => ({ current: mocks.subscription }) }));
vi.mock('convex-helpers/react/sessions', () => ({ useSessionId: () => ['session', vi.fn(), Promise.resolve('session')], useSessionAction: () => mocks.portal }));
vi.mock('@/modules/app/useAppInfo', () => ({ usePaymentsAvailable: () => mocks.available }));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.auth }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mocks.checkout === 'returned' ? 'checkout=returned' : '') }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: ReactNode } & ComponentProps<'a'>) => <a href={href} {...props}>{children}</a> }));

beforeEach(() => { mocks.available = true; mocks.auth = { state: 'authenticated', user: { type: 'full' } }; mocks.subscription = null; mocks.checkout = 'none'; mocks.portal.mockReset(); mocks.assign.mockReset(); Object.defineProperty(window, 'location', { value: { assign: mocks.assign }, writable: true }); });
describe('BillingPage', () => {
  it('shows the no-subscription path for a full account', async () => {
    render(<BillingPage />);
    expect(await screen.findByText('No subscription yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/pricing');
  });
  it('shows the returned checkout waiting state until a nonterminal record arrives', async () => {
    mocks.checkout = 'returned';
    const view = render(<BillingPage />);
    expect(await screen.findByRole('status')).toHaveTextContent('Waiting for payment confirmation');
    mocks.subscription = { planKey: 'pro', status: 'active', providerStatus: 'active', currentPeriodEnd: Date.UTC(2027, 2, 4), endedAt: null, cancelAtPeriodEnd: false, canStartCheckout: false };
    view.rerender(<BillingPage />);
    expect(await screen.findByText('Pro')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for payment confirmation')).not.toBeInTheDocument();
  });

  it('shows renewal details for an active subscription', async () => {
    mocks.subscription = { planKey: 'basic', status: 'active', providerStatus: 'active', currentPeriodEnd: Date.UTC(2027, 2, 4), endedAt: null, cancelAtPeriodEnd: false, canStartCheckout: false };
    render(<BillingPage />);
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Next renewal')).toBeInTheDocument();
    expect(screen.getByText('Mar 4, 2027')).toBeInTheDocument();
  });

  it.each([
    ['past_due', 'past_due', 'Past due'],
    ['active', 'paused', 'Paused'],
    ['incomplete', 'incomplete', 'Incomplete'],
    ['expired', 'incomplete_expired', 'Expired'],
  ] as const)('does not show renewal for %s', async (status, providerStatus, label) => {
    mocks.subscription = { planKey: 'basic', status, providerStatus, currentPeriodEnd: Date.UTC(2027, 2, 4), endedAt: null, cancelAtPeriodEnd: false, canStartCheckout: false };
    render(<BillingPage />);
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(screen.queryByText('Next renewal')).not.toBeInTheDocument();
  });

  it('offers a restart link for an expired subscription that can restart checkout', async () => {
    mocks.subscription = { planKey: 'pro', status: 'expired', providerStatus: 'incomplete_expired', currentPeriodEnd: Date.UTC(2027, 2, 4), endedAt: Date.UTC(2027, 2, 4), cancelAtPeriodEnd: false, canStartCheckout: true };
    render(<BillingPage />);
    expect(await screen.findByText('Access ended')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a new subscription' })).toHaveAttribute('href', '/pricing');
  });

  it('opens the portal once and navigates to its URL', async () => {
    mocks.subscription = { planKey: 'basic', status: 'active', providerStatus: 'active', currentPeriodEnd: Date.UTC(2027, 2, 4), endedAt: null, cancelAtPeriodEnd: false, canStartCheckout: false };
    mocks.portal.mockResolvedValue({ url: 'https://portal.example' });
    render(<BillingPage />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Manage subscription' }));
    expect(mocks.portal).toHaveBeenCalledTimes(1);
    expect(mocks.assign).toHaveBeenCalledWith('https://portal.example');
  });
});
