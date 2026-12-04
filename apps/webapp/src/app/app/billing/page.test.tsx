import { render, screen } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BillingPage from './page';

const mocks = vi.hoisted(() => ({ available: null as boolean | null, auth: undefined as unknown, subscription: undefined as unknown, checkout: 'none', portal: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({ api: { payments: { getCurrentSubscription: 'getCurrentSubscription', createCustomerSession: 'createCustomerSession' } } }));
vi.mock('convex/react', () => ({ useQueries: () => ({ current: mocks.subscription }) }));
vi.mock('convex-helpers/react/sessions', () => ({ useSessionId: () => ['session', vi.fn(), Promise.resolve('session')], useSessionAction: () => mocks.portal }));
vi.mock('@/modules/app/useAppInfo', () => ({ usePaymentsAvailable: () => mocks.available }));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.auth }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mocks.checkout === 'returned' ? 'checkout=returned' : '') }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: ReactNode } & ComponentProps<'a'>) => <a href={href} {...props}>{children}</a> }));

beforeEach(() => { mocks.available = true; mocks.auth = { state: 'authenticated', user: { type: 'full' } }; mocks.subscription = null; mocks.checkout = 'none'; mocks.portal.mockReset(); });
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
});
