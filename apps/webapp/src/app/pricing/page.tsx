'use client';
import { featureFlags } from '@workspace/backend/config/featureFlags';
import { PAYMENT_PLANS, type PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionAction } from 'convex-helpers/react/sessions';
import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError, toClientError } from '@/lib/errors';
import {
  useAppInfo,
  useGoogleAuthAvailable,
  usePaymentsAvailable,
  usePaymentsDeploymentOpen,
} from '@/modules/app/useAppInfo';
import { useAuthState } from '@/modules/auth/AuthProvider';
import { PaymentsUnavailableCard } from '@/modules/payments/PaymentsUnavailableCard';
import { PlanCard, type PlanAction } from '@/modules/payments/PlanCard';
import {
  useBillingSubscriptions,
  type BillingCard,
} from '@/modules/payments/useCurrentSubscription';

function resolvePlanAction(input: {
  planKey: PaymentPlanKey;
  isGuest: boolean;
  isAnonymous: boolean;
  isFullUser: boolean;
  googleAuthAvailable: boolean | null;
  hasBlockingSubscription: boolean;
  blockingCards: { planKey: PaymentPlanKey }[];
  currentPlans: Set<PaymentPlanKey>;
  pendingPlan: PaymentPlanKey | null;
  onSubscribe: (planKey: PaymentPlanKey) => void;
}): PlanAction {
  const { planKey, isGuest, isAnonymous, isFullUser, googleAuthAvailable } = input;
  if (featureFlags.disableLogin) return { kind: 'none', label: 'Sign-in is unavailable' };
  if (isGuest)
    return {
      kind: 'link',
      href: '/login?returnTo=/pricing',
      label: 'Sign in to subscribe',
      variant: 'outline',
    };
  if (isAnonymous)
    return {
      kind: 'link',
      href: '/app/profile',
      label: googleAuthAvailable === true ? 'Use a full account' : 'Open profile',
      variant: 'outline',
    };
  if (input.hasBlockingSubscription) return blockingPlanAction(input, planKey);
  return {
    kind: 'subscribe',
    label: 'Subscribe',
    onClick: () => input.onSubscribe(planKey),
    pending: input.pendingPlan === planKey,
    disabled: input.pendingPlan !== null || !isFullUser,
  };
}

function blockingPlanAction(
  input: Pick<Parameters<typeof resolvePlanAction>[0], 'blockingCards' | 'currentPlans'>,
  planKey: PaymentPlanKey
): PlanAction {
  const singleBlocking = input.blockingCards.length === 1;
  const matches = input.currentPlans.has(planKey);
  const direct = singleBlocking && matches;
  return {
    kind: 'link',
    href: '/app/billing',
    label: direct ? 'Manage billing' : 'Manage subscription',
    variant: direct ? 'default' : 'outline',
  };
}

function checkoutFailure(error: unknown) {
  const parsed = toClientError(error);
  const reason =
    parsed.code === 'CONFLICT' && typeof parsed.details?.reason === 'string'
      ? parsed.details.reason
      : null;
  const message =
    reason === 'existing_subscription'
      ? 'You already have a subscription. Manage it from billing.'
      : reason === 'checkout_in_progress'
        ? 'A checkout is already in progress. Complete it or wait for it to expire before starting another.'
        : undefined;
  return {
    reason,
    message:
      message ??
      describeError(error, { fallback: 'Checkout could not start. Please try again.' }).message,
  };
}

function usePricingCheckout() {
  const createCheckout = useSessionAction(api.payments.createCheckout);
  const [pendingPlan, setPendingPlan] = useState<PaymentPlanKey | null>(null);
  const pendingRef = useRef(false);
  const [checkoutError, setCheckoutError] = useState<{
    planKey: PaymentPlanKey;
    message: string;
    showManage: boolean;
  } | null>(null);
  const handleSubscribe = useCallback(
    async (planKey: PaymentPlanKey) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setCheckoutError(null);
      setPendingPlan(planKey);
      try {
        const { url } = await createCheckout({ planKey });
        window.location.assign(url);
      } catch (error) {
        const failure = checkoutFailure(error);
        setCheckoutError({
          planKey,
          message: failure.message,
          showManage: failure.reason === 'existing_subscription',
        });
        pendingRef.current = false;
        setPendingPlan(null);
      }
    },
    [createCheckout]
  );
  return { pendingPlan, checkoutError, handleSubscribe };
}

function getBillingCards(billingState: ReturnType<typeof useBillingSubscriptions>) {
  if (billingState.status !== 'ready') return { cards: [], hasBlockingSubscription: false };
  return billingState.billing;
}

function isCheckoutUnavailable(
  paymentsAvailable: boolean | null,
  billingState: ReturnType<typeof useBillingSubscriptions>
) {
  return paymentsAvailable !== true || billingState.status === 'unavailable';
}

function isPricingLoading(
  deploymentOpen: boolean | null,
  appInfoLoading: boolean,
  authState: ReturnType<typeof useAuthState>,
  billingState: ReturnType<typeof useBillingSubscriptions>,
  paymentsAvailable: boolean | null
) {
  if (deploymentOpen === false) return false;
  return (
    appInfoLoading ||
    authState === undefined ||
    deploymentOpen === null ||
    (deploymentOpen === true && (billingState.status === 'loading' || paymentsAvailable === null))
  );
}

export default function PricingPage() {
  const { isLoading: appInfoLoading } = useAppInfo();
  const paymentsAvailable = usePaymentsAvailable();
  const deploymentOpen = usePaymentsDeploymentOpen();
  const googleAuthAvailable = useGoogleAuthAvailable();
  const authState = useAuthState();
  const billingState = useBillingSubscriptions();
  const { pendingPlan, checkoutError, handleSubscribe } = usePricingCheckout();
  const billing = getBillingCards(billingState);
  const cards = billing.cards;
  const hasBlockingSubscription = billing.hasBlockingSubscription;
  const blockingCards = cards.filter((card) => !card.canStartCheckout);
  const currentPlans = new Set(blockingCards.map((card) => card.planKey));
  const checkoutUnavailable = isCheckoutUnavailable(paymentsAvailable, billingState);
  const isLoading = isPricingLoading(
    deploymentOpen,
    appInfoLoading,
    authState,
    billingState,
    paymentsAvailable
  );
  const isFullUser = authState?.state === 'authenticated' && authState.user.type === 'full';
  const isAnonymous = authState?.state === 'authenticated' && authState.user.type === 'anonymous';
  const isGuest = authState?.state === 'unauthenticated';
  const actionForPlan = (planKey: PaymentPlanKey) =>
    resolvePlanAction({
      planKey,
      isGuest,
      isAnonymous,
      isFullUser,
      googleAuthAvailable,
      hasBlockingSubscription,
      blockingCards,
      currentPlans,
      pendingPlan,
      onSubscribe: (key) => void handleSubscribe(key),
    });
  const closed = deploymentOpen === false;
  const billingAction =
    cards.length > 0 ? { href: '/app/billing', label: 'View billing' } : undefined;
  return (
    <PricingPageContent
      isLoading={isLoading}
      closed={closed}
      checkoutUnavailable={checkoutUnavailable}
      billingAction={billingAction}
      isAnonymous={isAnonymous}
      googleAuthAvailable={googleAuthAvailable}
      blockingCards={blockingCards}
      currentPlans={currentPlans}
      actionForPlan={actionForPlan}
      checkoutError={checkoutError}
    />
  );
}

type PricingContentProps = {
  isLoading: boolean;
  closed: boolean;
  checkoutUnavailable: boolean;
  billingAction?: { href: string; label: string };
  isAnonymous: boolean;
  googleAuthAvailable: boolean | null;
  blockingCards: Pick<BillingCard, 'status'>[];
  currentPlans: Set<PaymentPlanKey>;
  actionForPlan: (planKey: PaymentPlanKey) => PlanAction;
  checkoutError: { planKey: PaymentPlanKey; message: string; showManage: boolean } | null;
};

function PricingPageContent({
  isLoading,
  closed,
  checkoutUnavailable,
  billingAction,
  isAnonymous,
  googleAuthAvailable,
  blockingCards,
  currentPlans,
  actionForPlan,
  checkoutError,
}: PricingContentProps) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold uppercase tracking-tight md:text-3xl">Pricing</h1>
        <p className="text-sm text-muted-foreground">
          {checkoutUnavailable || closed
            ? 'Subscription plans for this app.'
            : 'Monthly plans in US dollars. Manage your subscription from billing.'}
        </p>
      </header>
      <PricingBody
        isLoading={isLoading}
        closed={closed}
        checkoutUnavailable={checkoutUnavailable}
        billingAction={billingAction}
        isAnonymous={isAnonymous}
        googleAuthAvailable={googleAuthAvailable}
        blockingCards={blockingCards}
        currentPlans={currentPlans}
        actionForPlan={actionForPlan}
        checkoutError={checkoutError}
      />
    </main>
  );
}

function PricingBody(props: PricingContentProps) {
  if (props.isLoading) return <PricingSkeleton />;
  if (props.closed || props.checkoutUnavailable)
    return (
      <div className="mt-6 max-w-xl">
        <PaymentsUnavailableCard
          title="Plans are not available"
          description={
            props.closed
              ? 'Subscriptions are not available in this deployment.'
              : 'New subscriptions are not available right now.'
          }
          action={props.closed ? undefined : props.billingAction}
        />
      </div>
    );
  return (
    <>
      <PricingContextAlerts
        isAnonymous={props.isAnonymous}
        googleAuthAvailable={props.googleAuthAvailable}
        blockingCards={props.blockingCards}
      />
      <PlanGrid
        currentPlans={props.currentPlans}
        resolvePlanAction={props.actionForPlan}
        checkoutError={props.checkoutError}
      />
    </>
  );
}

function PricingContextAlerts({
  isAnonymous,
  googleAuthAvailable,
  blockingCards,
}: {
  isAnonymous: boolean;
  googleAuthAvailable: boolean | null;
  blockingCards: Pick<BillingCard, 'status'>[];
}) {
  const needsAttention = blockingCards.some(
    (card) => card.status !== 'active' && card.status !== 'trialing'
  );
  return (
    <>
      {isAnonymous && (
        <Alert className="mt-6">
          <AlertCircle />
          <AlertDescription>
            {googleAuthAvailable === true
              ? 'Subscriptions need a full account. Connect Google from your profile to upgrade this temporary account.'
              : 'Subscriptions need a full account. Account upgrades are not available right now; see your profile for account details.'}
          </AlertDescription>
        </Alert>
      )}
      {featureFlags.disableLogin && (
        <Alert className="mt-6">
          <AlertDescription>
            Sign-in is unavailable. You cannot start a subscription right now.
          </AlertDescription>
        </Alert>
      )}
      {needsAttention && (
        <Alert className="mt-6">
          <AlertCircle />
          <AlertDescription>
            Your subscription needs attention.{' '}
            <Link href="/app/billing" className="text-foreground underline underline-offset-4">
              Open billing
            </Link>
            .
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function PricingSkeleton() {
  return (
    <div
      className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-3 lg:gap-4"
      aria-busy="true"
      aria-label="Loading plans"
    >
      {[0, 1, 2].map((i) => (
        <Card key={i} className="flex min-h-[264px] flex-col sm:min-h-[280px]" aria-hidden="true">
          <CardHeader className="gap-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-9 w-24" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </CardHeader>
          <CardContent className="mt-auto">
            <Skeleton className="h-10 w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function PlanGrid({
  currentPlans,
  resolvePlanAction,
  checkoutError,
}: {
  currentPlans: Set<string>;
  resolvePlanAction: (planKey: PaymentPlanKey) => PlanAction;
  checkoutError: { planKey: PaymentPlanKey; message: string; showManage: boolean } | null;
}) {
  return (
    <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-3 lg:gap-4">
      {(Object.keys(PAYMENT_PLANS) as PaymentPlanKey[]).map((planKey) => (
        <PlanCard
          key={planKey}
          planKey={planKey}
          name={PAYMENT_PLANS[planKey].name}
          amountCents={PAYMENT_PLANS[planKey].amountCents}
          description={PAYMENT_PLANS[planKey].description}
          isCurrent={currentPlans.has(planKey)}
          action={resolvePlanAction(planKey)}
          statusMessage={checkoutError?.planKey === planKey ? checkoutError.message : null}
          manageHref={
            checkoutError?.planKey === planKey && checkoutError.showManage
              ? '/app/billing'
              : undefined
          }
        />
      ))}
    </div>
  );
}
