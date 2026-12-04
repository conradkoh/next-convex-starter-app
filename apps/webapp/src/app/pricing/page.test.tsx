import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PricingPage from './page';

const mocks = vi.hoisted(() => ({ appLoading: true, available: null as boolean | null, auth: undefined as unknown, subscription: undefined as unknown, checkout: vi.fn(), assign: vi.fn(), queryMap: {} as Record<string, unknown> }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({ api: { payments: { getCurrentSubscription: 'payments:getCurrentSubscription', createCheckout: 'payments:createCheckout' } } }));
vi.mock('convex/react', () => ({ useQueries: (queries: Record<string, unknown>) => { mocks.queryMap = queries; return { current: mocks.subscription }; } }));
vi.mock('convex-helpers/react/sessions', () => ({ useSessionId: () => ['session-id', vi.fn(), Promise.resolve('session-id')], useSessionAction: () => mocks.checkout }));
vi.mock('@/modules/app/useAppInfo', () => ({ useAppInfo: () => ({ isLoading: mocks.appLoading }), usePaymentsAvailable: () => mocks.available, useGoogleAuthAvailable: () => true }));
vi.mock('@/modules/auth/AuthProvider', () => ({ useAuthState: () => mocks.auth }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: ReactNode } & ComponentProps<'a'>) => <a href={href} {...props}>{children}</a> }));

beforeEach(() => { mocks.appLoading = true; mocks.available = null; mocks.auth = undefined; mocks.subscription = undefined; mocks.checkout.mockReset(); mocks.assign.mockReset(); mocks.queryMap = {}; vi.stubGlobal('location', { ...window.location, assign: mocks.assign }); });

describe('PricingPage', () => {
  it('shows only the unavailable state and skips the subscription query', () => {
    mocks.appLoading = false; mocks.available = false; mocks.auth = { state: 'unauthenticated' };
    render(<PricingPage />);
    expect(screen.getByRole('heading', { name: 'Plans are not available' })).toBeInTheDocument();
    expect(screen.queryByText('$10')).not.toBeInTheDocument();
    expect(mocks.queryMap).toEqual({});
  });

  it('renders plans after loading and redirects once after checkout', async () => {
    mocks.appLoading = false; mocks.available = true; mocks.auth = { state: 'authenticated', user: { type: 'full' } }; mocks.subscription = null;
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
});
