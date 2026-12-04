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
import { useAppInfo, useGoogleAuthAvailable, usePaymentsAvailable } from '@/modules/app/useAppInfo';
import { useAuthState } from '@/modules/auth/AuthProvider';
import { PaymentsUnavailableCard } from '@/modules/payments/PaymentsUnavailableCard';
import { PlanCard, type PlanAction } from '@/modules/payments/PlanCard';
import {
  useCurrentSubscription,
  type CurrentSubscription,
} from '@/modules/payments/useCurrentSubscription';

export default function PricingPage() {
  const { isLoading: appInfoLoading } = useAppInfo();
  const paymentsAvailable = usePaymentsAvailable();
  const googleAuthAvailable = useGoogleAuthAvailable();
  const authState = useAuthState();
  const subscriptionState = useCurrentSubscription();
  const createCheckout = useSessionAction(api.payments.createCheckout);
  const [pendingPlan, setPendingPlan] = useState<PaymentPlanKey | null>(null);
  const pendingRef = useRef(false);
  const [checkoutError, setCheckoutError] = useState<{
    planKey: PaymentPlanKey;
    message: string;
    showManage: boolean;
  } | null>(null);
  const isAuthLoading = authState === undefined;
  const unavailable = paymentsAvailable === false || subscriptionState.status === 'unavailable';
  const isLoading =
    (appInfoLoading || isAuthLoading || subscriptionState.status === 'loading') && !unavailable;
  const isFullUser = authState?.state === 'authenticated' && authState.user.type === 'full';
  const isAnonymous = authState?.state === 'authenticated' && authState.user.type === 'anonymous';
  const isGuest = authState?.state === 'unauthenticated';
  const subscription = subscriptionState.status === 'ready' ? subscriptionState.subscription : null;
  const hasNonTerminal = subscription !== null && subscription.canStartCheckout === false;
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
        const described = describeError(error, {
          fallback: 'Checkout could not start. Please try again.',
        });
        const parsed = toClientError(error);
        setCheckoutError({
          planKey,
          message: described.message,
          showManage:
            parsed.code === 'CONFLICT' && parsed.details.reason === 'existing_subscription',
        });
        pendingRef.current = false;
        setPendingPlan(null);
      }
    },
    [createCheckout]
  );
  const resolvePlanAction = (planKey: PaymentPlanKey): PlanAction => {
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
    if (hasNonTerminal)
      return {
        kind: 'link',
        href: '/app/billing',
        label: subscription?.planKey === planKey ? 'Manage billing' : 'Manage subscription',
        variant: subscription?.planKey === planKey ? 'default' : 'outline',
      };
    return {
      kind: 'subscribe',
      label: 'Subscribe',
      onClick: () => void handleSubscribe(planKey),
      pending: pendingPlan === planKey,
      disabled: pendingPlan !== null || !isFullUser,
    };
  };
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold uppercase tracking-tight md:text-3xl">Pricing</h1>
        <p className="text-sm text-muted-foreground">
          {unavailable
            ? 'Subscription plans for this app.'
            : 'Monthly plans in US dollars. Manage your subscription from billing.'}
        </p>
      </header>
      {isLoading && (
        <div
          className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-3 lg:gap-4"
          aria-busy="true"
          aria-label="Loading plans"
        >
          {[0, 1, 2].map((i) => (
            <Card
              key={i}
              className="flex min-h-[264px] flex-col sm:min-h-[280px]"
              aria-hidden="true"
            >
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
      )}
      {!isLoading && unavailable && (
        <div className="mt-6 max-w-xl">
          <PaymentsUnavailableCard
            title="Plans are not available"
            description="Subscriptions are not available in this deployment."
          />
        </div>
      )}
      {!isLoading && !unavailable && (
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
          {hasNonTerminal &&
            subscription &&
            !['active', 'trialing'].includes(subscription.status) && (
              <Alert className="mt-6">
                <AlertCircle />
                <AlertDescription>
                  Your subscription needs attention.{' '}
                  <Link
                    href="/app/billing"
                    className="text-foreground underline underline-offset-4"
                  >
                    Open billing
                  </Link>
                  .
                </AlertDescription>
              </Alert>
            )}
          <PlanGrid
            hasNonTerminal={hasNonTerminal}
            subscription={subscription}
            resolvePlanAction={resolvePlanAction}
            checkoutError={checkoutError}
          />
        </>
      )}
    </div>
  );
}

function PlanGrid({
  hasNonTerminal,
  subscription,
  resolvePlanAction,
  checkoutError,
}: {
  hasNonTerminal: boolean;
  subscription: CurrentSubscription | null;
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
          isCurrent={hasNonTerminal && subscription?.planKey === planKey}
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
