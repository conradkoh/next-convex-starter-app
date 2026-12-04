'use client';
import { PAYMENT_PLANS } from '@workspace/backend/config/paymentPlans';
import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionAction } from 'convex-helpers/react/sessions';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { UnauthorizedPage } from '@/components/UnauthorizedPage';
import { describeError } from '@/lib/errors';
import { usePaymentsAvailable } from '@/modules/app/useAppInfo';
import { useAuthState } from '@/modules/auth/AuthProvider';
import { describeSubscription } from '@/modules/payments/format';
import { PaymentsUnavailableCard } from '@/modules/payments/PaymentsUnavailableCard';
import { SubscriptionStatusCard } from '@/modules/payments/SubscriptionStatusCard';
import {
  useCurrentSubscription,
  type CurrentSubscription,
} from '@/modules/payments/useCurrentSubscription';

export default function BillingPage() {
  return (
    <Suspense fallback={<BillingSkeleton />}>
      <BillingContent />
    </Suspense>
  );
}
function BillingContent() {
  const searchParams = useSearchParams();
  const returned = searchParams.get('checkout') === 'returned';
  const paymentsAvailable = usePaymentsAvailable();
  const authState = useAuthState();
  const subscriptionState = useCurrentSubscription();
  const createPortal = useSessionAction(api.payments.createCustomerSession);
  const [isManaging, setIsManaging] = useState(false);
  const managePending = useRef(false);
  const [manageError, setManageError] = useState<string | null>(null);
  const handleManage = useCallback(async () => {
    if (managePending.current) return;
    managePending.current = true;
    setManageError(null);
    setIsManaging(true);
    try {
      const { url } = await createPortal();
      window.location.assign(url);
    } catch (error) {
      setManageError(
        describeError(error, { fallback: 'Could not open billing. Please try again.' }).message
      );
      managePending.current = false;
      setIsManaging(false);
    }
  }, [createPortal]);
  if (authState?.state === 'unauthenticated') return <UnauthorizedPage />;
  const isAnonymous = authState?.state === 'authenticated' && authState.user.type === 'anonymous';
  const subscription = subscriptionState.status === 'ready' ? subscriptionState.subscription : null;
  const unavailable = paymentsAvailable === false || subscriptionState.status === 'unavailable';
  const isLoading =
    authState === undefined || paymentsAvailable === null || subscriptionState.status === 'loading';
  const waiting =
    returned &&
    subscriptionState.status === 'ready' &&
    (subscription === null || subscription.canStartCheckout);
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 sm:py-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold uppercase tracking-tight md:text-3xl">Billing</h1>
        <p className="text-sm text-muted-foreground">
          Manage your subscription and payment details.
        </p>
      </header>
      <div className="mt-6">
        <BillingStates
          isLoading={isLoading}
          unavailable={unavailable}
          waiting={waiting}
          subscription={subscription}
          isAnonymous={isAnonymous}
          isManaging={isManaging}
          manageError={manageError}
          onManage={() => void handleManage()}
        />
      </div>
    </div>
  );
}

function BillingStates({
  isLoading,
  unavailable,
  waiting,
  subscription,
  isAnonymous,
  isManaging,
  manageError,
  onManage,
}: {
  isLoading: boolean;
  unavailable: boolean;
  waiting: boolean;
  subscription: CurrentSubscription | null;
  isAnonymous: boolean;
  isManaging: boolean;
  manageError: string | null;
  onManage: () => void;
}) {
  if (isLoading) return <BillingSkeleton />;
  if (unavailable) {
    return (
      <PaymentsUnavailableCard
        title="Billing is not available"
        description="Payments are not configured for this deployment."
        action={{ href: '/app', label: 'Back to dashboard' }}
      />
    );
  }
  if (waiting) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-3 pt-6">
          <div className="flex items-center gap-2" role="status" aria-live="polite">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
            <h2 className="text-base font-medium">Waiting for payment confirmation</h2>
          </div>
          <p className="text-sm text-muted-foreground">
            Polar is confirming your subscription. This page updates automatically.
          </p>
          <Link href="/pricing" className="block w-full sm:w-auto">
            <Button variant="outline" className="w-full sm:w-auto">
              View plans
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }
  if (subscription) {
    return (
      <SubscriptionStatusCard
        planName={PAYMENT_PLANS[subscription.planKey].name}
        presentation={describeSubscription(subscription)}
        isManaging={isManaging}
        manageError={manageError}
        onManage={onManage}
        restartHref={
          subscription.status === 'expired' && subscription.canStartCheckout
            ? '/pricing'
            : undefined
        }
      />
    );
  }
  return <NoSubscriptionCard isAnonymous={isAnonymous} />;
}

function NoSubscriptionCard({ isAnonymous }: { isAnonymous: boolean }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3 pt-6">
        <h2 className="text-base font-medium">
          {isAnonymous ? 'A full account is required' : 'No subscription yet'}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isAnonymous
            ? 'You are signed in with a temporary account. Subscriptions need a full account.'
            : 'You are not subscribed to a plan.'}
        </p>
        {isAnonymous && (
          <Link href="/app/profile" className="block w-full sm:w-auto">
            <Button className="w-full sm:w-auto">Open profile</Button>
          </Link>
        )}
        <Link href="/pricing" className="block w-full sm:w-auto">
          <Button variant={isAnonymous ? 'outline' : 'default'} className="w-full sm:w-auto">
            View plans
          </Button>
        </Link>
      </CardContent>
    </Card>
  );
}
function BillingSkeleton() {
  return (
    <div aria-busy="true" className="space-y-6">
      <span className="sr-only">Loading billing</span>
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-4 w-64" />
      <Card className="min-h-[368px]">
        <CardContent className="space-y-4 pt-6">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-10 w-40" />
        </CardContent>
      </Card>
    </div>
  );
}
