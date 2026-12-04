'use client';

import { PAYMENT_PLANS, type PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import { api } from '@workspace/backend/convex/_generated/api';
import {
  useSessionAction,
  useSessionMutation,
  useSessionQuery,
} from 'convex-helpers/react/sessions';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  ExternalLink,
  Loader2,
  RotateCcw,
  Save,
  TestTube,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { CopyValueRow } from '@/components/CopyValueRow';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { describeError, toClientError } from '@/lib/errors';
import { useAppInfo } from '@/modules/app/useAppInfo';
import { formatSavedAt } from '@/modules/payments/format';

type FieldKey =
  | 'environment'
  | 'appOrigin'
  | 'organizationId'
  | 'accessToken'
  | 'webhookSecret'
  | 'basic'
  | 'pro'
  | 'business';
type Draft = {
  environment: 'sandbox' | 'production';
  appOrigin: string;
  organizationId: string;
  accessToken: string;
  webhookSecret: string;
  productIds: Record<PaymentPlanKey, string>;
};
const EMPTY: Draft = {
  environment: 'sandbox',
  appOrigin: '',
  organizationId: '',
  accessToken: '',
  webhookSecret: '',
  productIds: { basic: '', pro: '', business: '' },
};
const FIELD_IDS: Record<FieldKey, string> = {
  environment: 'payments-environment',
  appOrigin: 'payments-app-origin',
  organizationId: 'payments-organization-id',
  accessToken: 'payments-access-token',
  webhookSecret: 'payments-webhook-secret',
  basic: 'payments-product-basic',
  pro: 'payments-product-pro',
  business: 'payments-product-business',
};
const FIELD_LABELS: Record<FieldKey, string> = {
  environment: 'Environment',
  appOrigin: 'App origin',
  organizationId: 'Organization ID',
  accessToken: 'Access token',
  webhookSecret: 'Webhook secret',
  basic: 'Basic product ID',
  pro: 'Pro product ID',
  business: 'Business product ID',
};

export default function PaymentsAdminPage() {
  const { appInfo, isLoading } = useAppInfo();
  if (isLoading)
    return (
      <div aria-busy="true" className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  if (!appInfo?.paymentsDetails || appInfo.paymentsDetails.killSwitchOn) return <LockedState />;
  return <PolarConfigForm />;
}

function LockedState() {
  return (
    <div className="space-y-6">
      <header className="space-y-2 pt-6">
        <h1 className="text-2xl font-bold md:text-3xl">Payment Configuration</h1>
        <p className="text-sm text-muted-foreground md:text-base">
          Configure Polar checkout, webhooks, and plan mapping.
        </p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle>Payments are disabled in this deployment</CardTitle>
          <CardDescription>The deployment kill switch for payments is on.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="text-muted-foreground">
            To configure Polar, set{' '}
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

function PolarConfigForm() {
  const query = useSessionQuery(api.system.payments.polar.getConfig);
  const save = useSessionMutation(api.system.payments.polar.updateConfig);
  const toggle = useSessionMutation(api.system.payments.polar.toggleEnabled);
  const test = useSessionAction(api.system.payments.polar.testConfig);
  const reset = useSessionMutation(api.system.payments.polar.resetConfig);
  const { copiedKey, failedKey, copy } = useCopyToClipboard();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [dirty, setDirty] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [result, setResult] = useState<{
    variant: 'default' | 'destructive';
    title: string;
    message: string;
    issues?: string[];
    conflict?: boolean;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [togglePending, setTogglePending] = useState(false);
  const togglePendingRef = useRef(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [tokenFocused, setTokenFocused] = useState(false);
  const [secretFocused, setSecretFocused] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const resetRef = useRef<HTMLButtonElement>(null);
  const refs = useRef<Partial<Record<FieldKey, HTMLInputElement | null>>>({});
  const config = query?.config;

  useEffect(() => {
    if (!query || dirty) return;
    setDraft(
      config
        ? {
            environment: config.environment,
            appOrigin: config.appOrigin,
            organizationId: config.organizationId,
            accessToken: '',
            webhookSecret: '',
            productIds: { ...config.productIds },
          }
        : EMPTY
    );
    setFieldErrors({});
  }, [query, config, dirty]);

  const update = (field: FieldKey, value: string) => {
    setDraft((current) =>
      field === 'basic' || field === 'pro' || field === 'business'
        ? { ...current, productIds: { ...current.productIds, [field]: value } }
        : { ...current, [field]: value }
    );
    setDirty(true);
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setResult(null);
  };
  const payload = () => ({
    environment: draft.environment,
    appOrigin: draft.appOrigin.trim(),
    organizationId: draft.organizationId.trim(),
    accessToken: draft.accessToken.trim() || undefined,
    webhookSecret: draft.webhookSecret.trim() || undefined,
    productIds: {
      basic: draft.productIds.basic.trim(),
      pro: draft.productIds.pro.trim(),
      business: draft.productIds.business.trim(),
    },
  });
  const validate = () => {
    const fields: FieldKey[] = [
      'environment',
      'appOrigin',
      'organizationId',
      'accessToken',
      'webhookSecret',
      'basic',
      'pro',
      'business',
    ];
    const errors: Partial<Record<FieldKey, string>> = {};
    for (const field of fields) {
      const value =
        field === 'basic' || field === 'pro' || field === 'business'
          ? draft.productIds[field]
          : draft[field];
      const savedSecret =
        (field === 'accessToken' && config?.hasAccessToken) ||
        (field === 'webhookSecret' && config?.hasWebhookSecret);
      if (!value.trim() && !savedSecret) errors[field] = `${FIELD_LABELS[field]} is required`;
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      const firstError = fields.find((field) => errors[field]);
      if (firstError === 'environment') document.getElementById(FIELD_IDS.environment)?.focus();
      else if (firstError) refs.current[firstError]?.focus();
      return false;
    }
    return true;
  };
  const handleSave = async () => {
    if (pending || !validate()) return;
    setPending(true);
    setResult(null);
    try {
      const saved = await save({ ...payload(), expectedRevision: config?.revision ?? null });
      setDirty(false);
      setDraft((current) => ({ ...current, accessToken: '', webhookSecret: '' }));
      setResult({
        variant: 'default',
        title: 'Configuration saved',
        message: saved.message || 'Payment configuration saved.',
      });
    } catch (error) {
      const parsed = toClientError(error);
      const backendField = typeof parsed.details.field === 'string' ? parsed.details.field : '';
      const fieldMap: Record<string, FieldKey> = {
        environment: 'environment',
        appOrigin: 'appOrigin',
        organizationId: 'organizationId',
        accessToken: 'accessToken',
        webhookSecret: 'webhookSecret',
        'productIds.basic': 'basic',
        'productIds.pro': 'pro',
        'productIds.business': 'business',
      };
      const field = fieldMap[backendField];
      const message = describeError(error, {
        fallback: 'Could not save configuration. Please try again.',
      }).message;
      if (field) {
        setFieldErrors((current) => ({ ...current, [field]: message }));
        refs.current[field]?.focus();
      }
      setResult({
        variant: 'destructive',
        title: 'Could not save configuration',
        message:
          parsed.code === 'CONFLICT'
            ? 'This configuration changed in another session. Reload the saved values before saving again.'
            : field
              ? ''
              : message,
        conflict: parsed.code === 'CONFLICT',
      });
    } finally {
      setPending(false);
    }
  };
  const handleTest = async () => {
    if (pending || !validate()) return;
    setPending(true);
    setResult(null);
    try {
      const response = await test(payload());
      setResult({
        variant: response.success ? 'default' : 'destructive',
        title: response.success ? 'Configuration test passed' : 'Configuration test failed',
        message: response.message,
        issues: response.success ? undefined : response.details.issues,
      });
    } catch (error) {
      setResult({
        variant: 'destructive',
        title: 'Configuration test failed',
        message: describeError(error, {
          fallback: 'Could not test the configuration. Please try again.',
        }).message,
      });
    } finally {
      setPending(false);
    }
  };
  const handleToggle = async (enabled: boolean) => {
    if (togglePendingRef.current) return;
    togglePendingRef.current = true;
    setTogglePending(true);
    setToggleError(null);
    try {
      await toggle({ enabled, expectedRevision: config?.revision ?? null });
    } catch (error) {
      setToggleError(
        describeError(error, {
          fallback: 'Could not update payment availability. Please try again.',
        }).message
      );
    } finally {
      togglePendingRef.current = false;
      setTogglePending(false);
    }
  };
  const handleReset = async () => {
    setResetError(null);
    try {
      await reset({ expectedRevision: config?.revision ?? null });
      setResetOpen(false);
      setDraft(EMPTY);
      setDirty(false);
      setResult({
        variant: 'default',
        title: 'Configuration saved',
        message: 'Payment configuration removed.',
      });
    } catch (error) {
      setResetError(
        describeError(error, { fallback: 'Could not reset configuration. Please try again.' })
          .message
      );
    }
  };
  const complete = !!config?.hasAccessToken && !!config?.hasWebhookSecret;
  const helper = !complete
    ? 'Save a complete configuration before enabling payments.'
    : dirty
      ? 'Save your changes before enabling or disabling payments.'
      : config?.enabled
        ? 'Users can subscribe from pricing.'
        : 'Checkout and billing are turned off for users.';
  const overallStatus = config ? (config.enabled ? 'Ready' : 'Disabled') : 'Not configured';
  const overallTone = config?.enabled
    ? 'text-emerald-700 dark:text-emerald-400'
    : config
      ? 'text-amber-700 dark:text-amber-400'
      : 'text-red-700 dark:text-red-400';

  return (
    <div className="space-y-6">
      <header className="space-y-2 pt-6">
        <h1 className="text-2xl font-bold md:text-3xl">Payment Configuration</h1>
        <p className="text-sm text-muted-foreground md:text-base">
          Configure Polar checkout, webhooks, and plan mapping.
        </p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle>Payments Control</CardTitle>
          <CardDescription>Enable or disable subscriptions for users</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="payments-enabled" className="text-base font-medium">
                Payments
              </Label>
              <p id="payments-enabled-help" className="text-sm text-muted-foreground">
                {helper}
              </p>
            </div>
            <Switch
              id="payments-enabled"
              checked={config?.enabled ?? false}
              onCheckedChange={(value) => void handleToggle(value)}
              disabled={!complete || dirty || pending || togglePending}
              aria-describedby="payments-enabled-help"
            />
          </div>
          {toggleError && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {toggleError}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Configuration Status</CardTitle>
          <CardDescription>Current state of the Polar setup</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">Overall Status</span>
            <span
              className={`flex items-center gap-2 text-xs font-bold uppercase tracking-wider ${overallTone}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
              {overallStatus}
            </span>
          </div>
          <StatusRow
            label="Environment"
            value={
              config
                ? config.environment === 'sandbox'
                  ? 'Sandbox'
                  : 'Production'
                : 'Not configured'
            }
          />
          <StatusRow label="Access token" value={config?.hasAccessToken ? 'Set' : 'Not set'} />
          <StatusRow label="Webhook secret" value={config?.hasWebhookSecret ? 'Set' : 'Not set'} />
          <StatusRow
            label="Last saved"
            value={config ? formatSavedAt(config.configuredAt) : 'Never'}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Polar Configuration</CardTitle>
          <CardDescription>Credentials and product mapping</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {result && (
            <Alert variant={result.variant} className="mb-4">
              {result.variant === 'destructive' ? <AlertCircle /> : <CheckCircle2 />}
              <AlertTitle>{result.title}</AlertTitle>
              <AlertDescription>
                <p>{result.message}</p>
                {result.issues?.length ? (
                  <ul className="mt-2 list-disc space-y-1 pl-4">
                    {result.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                ) : null}
                {result.conflict && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setDirty(false);
                      setResult(null);
                    }}
                  >
                    Reload saved values
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label id="payments-environment-label" htmlFor="payments-environment">
              Environment
            </Label>
            <Select
              value={draft.environment}
              onValueChange={(value) => update('environment', String(value))}
            >
              <SelectTrigger
                id="payments-environment"
                aria-labelledby="payments-environment-label"
                aria-invalid={fieldErrors.environment ? true : undefined}
                aria-describedby={
                  fieldErrors.environment
                    ? 'payments-environment-error'
                    : 'payments-environment-help'
                }
                className="w-full sm:w-[200px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sandbox">Sandbox</SelectItem>
                <SelectItem value="production">Production</SelectItem>
              </SelectContent>
            </Select>
            <p id="payments-environment-help" className="text-xs text-muted-foreground">
              Sandbox uses Polar&apos;s test environment. Production charges real customers.
            </p>
            {fieldErrors.environment && (
              <p role="alert" id="payments-environment-error" className="text-xs text-destructive">
                {fieldErrors.environment}
              </p>
            )}
          </div>
          <TextField
            field="appOrigin"
            value={draft.appOrigin}
            error={fieldErrors.appOrigin}
            update={update}
            setRef={(node) => {
              refs.current.appOrigin = node;
            }}
          />
          <TextField
            field="organizationId"
            value={draft.organizationId}
            error={fieldErrors.organizationId}
            update={update}
            setRef={(node) => {
              refs.current.organizationId = node;
            }}
          />
          <SecretField
            field="accessToken"
            value={draft.accessToken}
            saved={!!config?.hasAccessToken}
            focused={tokenFocused}
            setFocused={setTokenFocused}
            reveal={showToken}
            setReveal={setShowToken}
            error={fieldErrors.accessToken}
            update={update}
            setRef={(node) => {
              refs.current.accessToken = node;
            }}
          />
          <SecretField
            field="webhookSecret"
            value={draft.webhookSecret}
            saved={!!config?.hasWebhookSecret}
            focused={secretFocused}
            setFocused={setSecretFocused}
            reveal={showSecret}
            setReveal={setShowSecret}
            error={fieldErrors.webhookSecret}
            update={update}
            setRef={(node) => {
              refs.current.webhookSecret = node;
            }}
          />
          <div className="space-y-3">
            <p className="text-sm font-medium">Plan products</p>
            <div className="grid gap-4 sm:grid-cols-3">
              {(Object.keys(PAYMENT_PLANS) as PaymentPlanKey[]).map((key) => (
                <TextField
                  key={key}
                  field={key}
                  value={draft.productIds[key]}
                  error={fieldErrors[key]}
                  update={update}
                  setRef={(node) => {
                    refs.current[key] = node;
                  }}
                />
              ))}
            </div>
            <p id="payments-products-help" className="text-xs text-muted-foreground">
              The Polar product ID for this plan. Each plan needs a different monthly product.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="payments-webhook-url">Webhook URL</Label>
            {query?.webhookUrl ? (
              <CopyValueRow
                id="payments-webhook-url"
                value={query.webhookUrl}
                copyLabel="Webhook URL"
                isCopied={copiedKey === query.webhookUrl}
                isFailed={failedKey === query.webhookUrl}
                onCopy={(value) => void copy(value, value)}
              />
            ) : (
              <Input
                id="payments-webhook-url"
                readOnly
                value="Available after the deployment URL is set"
                disabled
              />
            )}
            <p className="text-xs text-muted-foreground">
              Paste this into Polar&apos;s webhook settings.
            </p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              onClick={() => void handleSave()}
              disabled={pending}
              className="w-full sm:w-auto"
            >
              {pending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              {pending ? 'Saving…' : 'Save Configuration'}
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleTest()}
              disabled={pending}
              className="w-full sm:w-auto"
            >
              {pending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <TestTube className="mr-2 h-4 w-4" />
              )}
              Test Configuration
            </Button>
            {config && (
              <Button
                ref={resetRef}
                variant="destructive"
                onClick={() => setResetOpen(true)}
                disabled={pending}
                className="w-full sm:w-auto"
              >
                <RotateCcw className="mr-2 h-4 w-4" />
                Reset Configuration
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Setup Guide</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>Create monthly products in Polar for each plan.</li>
            <li>Copy the organization ID and product IDs into this form.</li>
            <li>Create an organization access token with the required permissions.</li>
            <li>Set the webhook URL and signing secret in Polar.</li>
          </ol>
          <a
            href="https://polar.sh/dashboard"
            target="_blank"
            rel="noreferrer"
            className="mt-4 inline-flex items-center gap-2 text-sm underline"
          >
            Open Polar dashboard <ExternalLink className="h-4 w-4" />
          </a>
        </CardContent>
      </Card>
      <AlertDialog
        open={resetOpen}
        onOpenChange={(open) => {
          setResetOpen(open);
          if (!open) {
            setResetError(null);
            requestAnimationFrame(() => resetRef.current?.focus());
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset payment configuration?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the saved Polar values and turns off new checkouts and billing management
              in this app. It does not cancel subscriptions or customers in Polar, and it does not
              delete recorded subscription state.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {resetError && (
            <p role="alert" className="text-sm text-destructive">
              {resetError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleReset()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Reset configuration
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function StatusRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span className="font-medium">{label}</span>
      <span>{value}</span>
    </div>
  );
}
function TextField({
  field,
  value,
  error,
  update,
  setRef,
}: {
  field: 'appOrigin' | 'organizationId' | PaymentPlanKey;
  value: string;
  error?: string;
  update: (field: FieldKey, value: string) => void;
  setRef: (node: HTMLInputElement | null) => void;
}) {
  const id = FIELD_IDS[field];
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{FIELD_LABELS[field]}</Label>
      <Input
        ref={setRef}
        id={id}
        value={value}
        onChange={(event) => update(field, event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          error
            ? `${id}-error`
            : field === 'appOrigin' || field === 'organizationId'
              ? undefined
              : 'payments-products-help'
        }
      />
      {error && (
        <p role="alert" id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
function SecretField({
  field,
  value,
  saved,
  focused,
  setFocused,
  reveal,
  setReveal,
  error,
  update,
  setRef,
}: {
  field: 'accessToken' | 'webhookSecret';
  value: string;
  saved: boolean;
  focused: boolean;
  setFocused: (value: boolean) => void;
  reveal: boolean;
  setReveal: (value: boolean) => void;
  error?: string;
  update: (field: FieldKey, value: string) => void;
  setRef: (node: HTMLInputElement | null) => void;
}) {
  const token = field === 'accessToken';
  const label = FIELD_LABELS[field];
  const id = FIELD_IDS[field];
  const display = saved && !focused && value === '' ? '•'.repeat(32) : value;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {saved && (
          <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
            Configured
          </span>
        )}
      </div>
      <div className="relative">
        <Input
          ref={setRef}
          id={id}
          type={reveal ? 'text' : 'password'}
          placeholder={
            saved
              ? `Enter a new ${token ? 'access token' : 'webhook secret'} (leave empty to keep current)`
              : token
                ? 'polar_oat_…'
                : 'whsec_…'
          }
          value={display}
          onChange={(event) => update(field, event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="pr-10"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : token ? `${id}-help` : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
          onClick={() => setReveal(!reveal)}
          tabIndex={-1}
        >
          {reveal ? (
            <EyeOff className="h-4 w-4 text-muted-foreground" />
          ) : (
            <Eye className="h-4 w-4 text-muted-foreground" />
          )}
          <span className="sr-only">
            {reveal
              ? `Hide ${token ? 'access token' : 'webhook secret'}`
              : `Show ${token ? 'access token' : 'webhook secret'}`}
          </span>
        </Button>
      </div>
      {error ? (
        <p role="alert" id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : token ? (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          Organization access token starting with polar_oat_. Needs organizations:read,
          products:read, checkouts:write, and customer_sessions:write.
        </p>
      ) : null}
    </div>
  );
}
