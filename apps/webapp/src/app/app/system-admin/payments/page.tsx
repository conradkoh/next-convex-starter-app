'use client';

import type { PaymentProvider } from '@workspace/backend/config/paymentProviders';
import { api } from '@workspace/backend/convex/_generated/api';
import {
  useSessionAction,
  useSessionMutation,
  useSessionQuery,
} from 'convex-helpers/react/sessions';
import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppInfo } from '@/modules/app/useAppInfo';
import { ActiveProviderCard } from '@/modules/payments/ActiveProviderCard';
import type { ProviderReadiness } from '@/modules/payments/ActiveProviderCard';
import type { ProviderFormValues } from '@/modules/payments/ProviderConfigForm';
import { POLAR_FORM_MODEL, STRIPE_FORM_MODEL } from '@/modules/payments/providerFormModel';
import { ProviderSection, ProviderSectionNav } from '@/modules/payments/ProviderSection';

export default function PaymentsAdminPage() {
  const { appInfo, isLoading } = useAppInfo();
  if (isLoading) return <PaymentsPageSkeleton />;
  if (!appInfo?.paymentsDetails || appInfo.paymentsDetails.killSwitchOn) return <LockedState />;
  return <PaymentsAdminPanel />;
}

function LockedState() {
  return (
    <div className="space-y-6">
      <header className="space-y-2 pt-6">
        <h1 className="text-2xl font-bold md:text-3xl">Payment Configuration</h1>
        <p className="text-sm text-muted-foreground md:text-base">
          Configure payment providers, test credentials, and choose which provider handles new
          subscriptions.
        </p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle>Payments are disabled in this deployment</CardTitle>
          <CardDescription>The deployment kill switch for payments is on.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="text-muted-foreground">
            To configure payment providers, set{' '}
            <code className="bg-muted px-1 py-0.5 font-mono text-xs">disablePayments</code> to{' '}
            <code className="bg-muted px-1 py-0.5 font-mono text-xs">false</code> in{' '}
            <code className="bg-muted px-1 py-0.5 font-mono text-xs">
              services/backend/config/featureFlags.ts
            </code>{' '}
            and redeploy.
          </p>
          <Link href="/app/system-admin" className="block w-full sm:w-auto">
            <Button variant="outline" className="w-full sm:w-auto">
              Back to System Admin
            </Button>
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}

function PaymentsPageSkeleton() {
  return (
    <div aria-busy="true" className="space-y-4 pt-6">
      <span className="sr-only">Loading payment configuration</span>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

function PaymentsAdminPanel() {
  const selection = useSessionQuery(api.system.payments.selection.getSelection);
  const polarResult = useSessionQuery(api.system.payments.polar.getConfig);
  const stripeResult = useSessionQuery(api.system.payments.stripe.getConfig);
  const setActiveProvider = useSessionMutation(api.system.payments.selection.setActiveProvider);
  const polarSave = useSessionMutation(api.system.payments.polar.updateConfig);
  const polarToggle = useSessionMutation(api.system.payments.polar.toggleEnabled);
  const polarTest = useSessionAction(api.system.payments.polar.testConfig);
  const polarReset = useSessionMutation(api.system.payments.polar.resetConfig);
  const stripeSave = useSessionMutation(api.system.payments.stripe.updateConfig);
  const stripeToggle = useSessionMutation(api.system.payments.stripe.toggleEnabled);
  const stripeTest = useSessionAction(api.system.payments.stripe.testConfig);
  const stripeReset = useSessionMutation(api.system.payments.stripe.resetConfig);
  const [dirty, setDirty] = useState<Record<PaymentProvider, boolean>>({
    polar: false,
    stripe: false,
  });
  if (!selection || !polarResult || !stripeResult) return <PaymentsPageSkeleton />;
  const mapReadiness = (provider: PaymentProvider): ProviderReadiness => ({
    status: selection.providers[provider].readiness,
    configRevision: selection.providers[provider].configRevision,
    hasNonterminalSubscriptions: selection.providers[provider].hasNonterminalSubscriptions,
  });
  const providers = { polar: mapReadiness('polar'), stripe: mapReadiness('stripe') };
  const saveProvider = (values: ProviderFormValues, expectedRevision: string | null) => {
    if (values.provider === 'polar') {
      const { provider: _provider, ...form } = values;
      return polarSave({ ...form, expectedRevision });
    }
    const { provider: _provider, ...form } = values;
    return stripeSave({ ...form, expectedRevision });
  };
  const testProvider = (values: ProviderFormValues) => {
    if (values.provider === 'polar') {
      const { provider: _provider, ...form } = values;
      return polarTest(form);
    }
    const { provider: _provider, ...form } = values;
    return stripeTest(form);
  };
  return (
    <div className="space-y-6 pt-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold md:text-3xl">Payment Configuration</h1>
        <p className="text-sm text-muted-foreground md:text-base">
          Configure payment providers, test credentials, and choose which provider handles new
          subscriptions.
        </p>
      </header>
      <ProviderSectionNav active={selection.activeProvider} providers={providers} />
      <ActiveProviderCard
        activeProvider={selection.activeProvider}
        selectionRevision={selection.selectionRevision}
        providers={providers}
        providerDirty={dirty}
        onSaveSelection={(args) => setActiveProvider(args)}
      />
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <ProviderSection
          provider="polar"
          providerReadiness={providers.polar}
          model={POLAR_FORM_MODEL}
          config={polarResult.config}
          webhookUrl={polarResult.webhookUrl}
          readiness={providers.polar.status}
          isActive={selection.activeProvider === 'polar'}
          hasNonterminalSubscriptions={providers.polar.hasNonterminalSubscriptions}
          onSave={saveProvider}
          onTest={testProvider}
          onToggle={async (enabled, expectedRevision) => {
            await polarToggle({ enabled, expectedRevision });
          }}
          onReset={(expectedRevision) => polarReset({ expectedRevision })}
          onDirtyChange={(value) => setDirty((current) => ({ ...current, polar: value }))}
        />
        <ProviderSection
          provider="stripe"
          providerReadiness={providers.stripe}
          model={STRIPE_FORM_MODEL}
          config={stripeResult.config}
          webhookUrl={stripeResult.webhookUrl}
          readiness={providers.stripe.status}
          isActive={selection.activeProvider === 'stripe'}
          hasNonterminalSubscriptions={providers.stripe.hasNonterminalSubscriptions}
          onSave={saveProvider}
          onTest={testProvider}
          onToggle={async (enabled, expectedRevision) => {
            await stripeToggle({ enabled, expectedRevision });
          }}
          onReset={(expectedRevision) => stripeReset({ expectedRevision })}
          onDirtyChange={(value) => setDirty((current) => ({ ...current, stripe: value }))}
        />
      </div>
      <SetupGuide />
    </div>
  );
}

function SetupGuide() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Setup guide</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-3">
          <h3 className="text-sm font-medium">Polar</h3>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>Create three monthly products in Polar.</li>
            <li>Copy the organization ID and product IDs into the Polar section.</li>
            <li>Create an organization access token with the required permissions.</li>
            <li>Add the Polar webhook URL and copy the signing secret.</li>
          </ol>
          <a
            href="https://polar.sh/dashboard"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 text-sm underline"
          >
            Open Polar dashboard <ExternalLink className="h-4 w-4" />
          </a>
        </div>
        <div className="space-y-3">
          <h3 className="text-sm font-medium">Stripe</h3>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>Create three monthly USD prices in Stripe.</li>
            <li>Copy your account ID and price IDs into the Stripe section.</li>
            <li>Create a secret key; test keys use sandbox.</li>
            <li>Add the Stripe webhook URL and copy the signing secret.</li>
          </ol>
          <a
            href="https://dashboard.stripe.com"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 text-sm underline"
          >
            Open Stripe dashboard <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      </CardContent>
    </Card>
  );
}
