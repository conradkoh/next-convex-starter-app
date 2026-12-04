import { render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Navigation } from './Navigation';

import { useAuthState } from '@/modules/auth/AuthProvider';

const appInfoMock = vi.hoisted(() => ({ available: null as boolean | null }));
vi.mock('@/modules/app/useAppInfo', () => ({ usePaymentsAvailable: () => appInfoMock.available }));

// Mock the auth module
vi.mock('@/modules/auth/AuthProvider', () => ({
  useAuthState: vi.fn(),
}));

// Mock next/link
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

// Mock UserMenu component
vi.mock('@/components/UserMenu', () => ({
  UserMenu: () => <div data-testid="user-menu">User Menu</div>,
}));

// Mock feature flags
vi.mock('@workspace/backend/config/featureFlags', () => ({
  featureFlags: {
    disableLogin: false,
  },
}));

describe('Navigation', () => {
  it.each([null, false])('hides Pricing when availability is %s', (available) => {
    appInfoMock.available = available;
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'unauthenticated',
      reason: 'test',
    });
    render(<Navigation />);
    expect(screen.queryByRole('link', { name: 'Pricing' })).not.toBeInTheDocument();
  });

  it('shows Pricing only when payments are available', () => {
    appInfoMock.available = true;
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'unauthenticated',
      reason: 'test',
    });
    render(<Navigation />);
    expect(screen.getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing');
  });

  it('renders login button when user is not authenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'unauthenticated',
      reason: 'test',
    });

    render(<Navigation />);

    expect(screen.getByRole('link', { name: /login/i })).toBeInTheDocument();
  });

  it('renders user menu when user is authenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'authenticated',
      user: {
        _id: 'test-user-id' as Id<'users'>,
        _creationTime: Date.now(),
        type: 'anonymous',
        name: 'Test User',
      },
      accessLevel: 'user',
      permissions: ['attendance:read', 'presentation:read'],
    });

    render(<Navigation />);

    expect(screen.getByTestId('user-menu')).toBeInTheDocument();
  });

  it('renders nothing when auth state is loading', () => {
    vi.mocked(useAuthState).mockReturnValue(undefined);

    render(<Navigation />);

    // Should not render login button or user menu
    expect(screen.queryByRole('link', { name: /login/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-menu')).not.toBeInTheDocument();
  });

  it('renders brand as non-link while auth state is loading', () => {
    vi.mocked(useAuthState).mockReturnValue(undefined);

    render(<Navigation />);

    expect(screen.getByText('Next Convex')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /next convex/i })).not.toBeInTheDocument();
  });

  it('links brand to / when user is unauthenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'unauthenticated',
      reason: 'test',
    });

    render(<Navigation />);

    const brandLink = screen.getByRole('link', { name: /next convex/i });
    expect(brandLink).toHaveAttribute('href', '/');
  });

  it('links brand to /app when user is authenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'authenticated',
      user: {
        _id: 'test-user-id' as Id<'users'>,
        _creationTime: Date.now(),
        type: 'anonymous',
        name: 'Test User',
      },
      accessLevel: 'user',
      permissions: ['attendance:read', 'presentation:read'],
    });

    render(<Navigation />);

    const brandLink = screen.getByRole('link', { name: /next convex/i });
    expect(brandLink).toHaveAttribute('href', '/app');
  });
});
