'use client';
import { PAYMENT_PLANS } from '@workspace/backend/config/paymentPlans';
import { PAYMENT_PROVIDER_LABELS } from '@workspace/backend/config/paymentProviders';
import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionAction } from 'convex-helpers/react/sessions';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { UnauthorizedPage } from '@/components/UnauthorizedPage';
import { describeError } from '@/lib/errors';
import { usePaymentsAvailable, usePaymentsDeploymentOpen } from '@/modules/app/useAppInfo';
import { useAuthState } from '@/modules/auth/AuthProvider';
import { describeSubscription } from '@/modules/payments/format';
import { PaymentsUnavailableCard } from '@/modules/payments/PaymentsUnavailableCard';
import { SubscriptionStatusCard } from '@/modules/payments/SubscriptionStatusCard';
import {
  useBillingSubscriptions,
  type BillingCard,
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
  const deploymentOpen = usePaymentsDeploymentOpen();
  const authState = useAuthState();
  const billingState = useBillingSubscriptions();
  const { managingRef, manageError, handleManage } = useBillingManagement();

  if (authState?.state === 'unauthenticated') return <UnauthorizedPage />;
  const isAnonymous = isAnonymousUser(authState);
  const isLoading = isBillingLoading(authState, deploymentOpen, billingState);
  const unavailable = isBillingUnavailable(deploymentOpen, billingState);
  const billing = billingForState(billingState);
  const cards = billing?.cards ?? [];
  const hasBlockingSubscription = billing?.hasBlockingSubscription ?? false;
  const checkoutReady = paymentsAvailable === true;
  const waiting = waitingForProvider(returned, billing, hasBlockingSubscription);
  const restartVisible = cards.length > 0 && !hasBlockingSubscription && checkoutReady;

  return (
    <BillingPageContent
      isLoading={isLoading}
      unavailable={unavailable}
      waiting={waiting}
      checkoutReady={checkoutReady}
      cards={cards}
      isAnonymous={isAnonymous}
      restartVisible={restartVisible}
      managingRef={managingRef}
      manageError={manageError}
      handleManage={handleManage}
    />
  );
}

function isAnonymousUser(authState: ReturnType<typeof useAuthState>) {
  return authState?.state === 'authenticated' && authState.user.type === 'anonymous';
}

function isBillingLoading(
  authState: ReturnType<typeof useAuthState>,
  deploymentOpen: boolean | null,
  billingState: ReturnType<typeof useBillingSubscriptions>
) {
  return (
    authState === undefined ||
    deploymentOpen === null ||
    (deploymentOpen === true && billingState.status === 'loading')
  );
}

function isBillingUnavailable(
  deploymentOpen: boolean | null,
  billingState: ReturnType<typeof useBillingSubscriptions>
) {
  return deploymentOpen === false || billingState.status === 'unavailable';
}

function billingForState(billingState: ReturnType<typeof useBillingSubscriptions>) {
  return billingState.status === 'ready' ? billingState.billing : null;
}

function waitingForProvider(
  returned: boolean,
  billing: ReturnType<typeof billingForState>,
  hasBlockingSubscription: boolean
) {
  return returned && billing !== null && !hasBlockingSubscription;
}

function BillingPageContent({
  isLoading,
  unavailable,
  waiting,
  checkoutReady,
  cards,
  isAnonymous,
  restartVisible,
  managingRef,
  manageError,
  handleManage,
}: {
  isLoading: boolean;
  unavailable: boolean;
  waiting: boolean;
  checkoutReady: boolean;
  cards: BillingCard[];
  isAnonymous: boolean;
  restartVisible: boolean;
  managingRef: string | null;
  manageError: { ref: string; message: string } | null;
  handleManage: (card: BillingCard) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 sm:py-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold uppercase tracking-tight md:text-3xl">Billing</h1>
        <p className="text-sm text-muted-foreground">
          Manage your subscriptions and payment details.
        </p>
      </header>
      <div className="mt-6">
        <BillingBody
          isLoading={isLoading}
          unavailable={unavailable}
          waiting={waiting}
          checkoutReady={checkoutReady}
          cards={cards}
          isAnonymous={isAnonymous}
          restartVisible={restartVisible}
          managingRef={managingRef}
          manageError={manageError}
          handleManage={handleManage}
        />
      </div>
    </div>
  );
}

function BillingBody(props: Parameters<typeof BillingPageContent>[0]) {
  if (props.unavailable)
    return <BillingUnavailable description="Payments are not configured for this deployment." />;
  if (props.isLoading) return <BillingSkeleton />;
  return (
    <>
      {props.waiting && <WaitingForProvider checkoutReady={props.checkoutReady} />}
      {props.cards.length > 0 ? <BillingSubscriptions {...props} /> : <BillingEmpty {...props} />}
    </>
  );
}

function BillingSubscriptions(props: Parameters<typeof BillingPageContent>[0]) {
  return (
    <>
      <ul aria-label="Your subscriptions" className="space-y-3">
        {props.cards.map((card) => {
          const providerLabel = PAYMENT_PROVIDER_LABELS[card.provider];
          return (
            <li key={card.subscriptionRef}>
              <SubscriptionStatusCard
                provider={card.provider}
                providerLabel={providerLabel}
                environment={card.environment}
                planName={PAYMENT_PLANS[card.planKey].name}
                presentation={describeSubscription(card, providerLabel)}
                manageAvailable={card.manageAvailable}
                manageDisabled={props.managingRef !== null}
                isManaging={props.managingRef === card.subscriptionRef}
                manageError={
                  props.manageError?.ref === card.subscriptionRef ? props.manageError.message : null
                }
                onManage={() => props.handleManage(card)}
              />
            </li>
          );
        })}
      </ul>
      {props.restartVisible && (
        <Link href="/pricing" className="mt-4 block text-sm underline underline-offset-4">
          Start a new subscription
        </Link>
      )}
    </>
  );
}

function BillingEmpty(props: Parameters<typeof BillingPageContent>[0]) {
  if (props.waiting) return null;
  if (props.checkoutReady) return <NoSubscriptionCard isAnonymous={props.isAnonymous} />;
  return (
    <BillingUnavailable description="You have no subscriptions, and new subscriptions are not available right now." />
  );
}

function useBillingManagement() {
  const createPortal = useSessionAction(api.payments.createCustomerSession);
  const [managingRef, setManagingRef] = useState<string | null>(null);
  const [manageError, setManageError] = useState<{ ref: string; message: string } | null>(null);
  const managePending = useRef(false);
  async function handleManage(card: BillingCard) {
    if (managePending.current) return;
    managePending.current = true;
    setManagingRef(card.subscriptionRef);
    setManageError(null);
    try {
      const { url } = await createPortal({ subscriptionRef: card.subscriptionRef });
      window.location.assign(url);
    } catch (error) {
      setManageError({
        ref: card.subscriptionRef,
        message: describeError(error, { fallback: 'Could not open billing. Please try again.' })
          .message,
      });
      managePending.current = false;
      setManagingRef(null);
    }
  }
  return { managingRef, manageError, handleManage };
}

function BillingUnavailable({ description }: { description: string }) {
  return (
    <PaymentsUnavailableCard
      title="Billing is not available"
      description={description}
      action={{ href: '/app', label: 'Back to dashboard' }}
    />
  );
}

function WaitingForProvider({ checkoutReady }: { checkoutReady: boolean }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3 pt-6">
        <div className="flex items-center gap-2" role="status" aria-live="polite">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
          <h2 className="text-base font-medium">Waiting for payment confirmation</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Your payment provider is confirming your subscription. This page updates automatically.
        </p>
        {checkoutReady && (
          <Link href="/pricing" className="block w-full sm:w-auto">
            <Button variant="outline" className="w-full sm:w-auto">
              View plans
            </Button>
          </Link>
        )}
      </CardContent>
    </Card>
  );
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
