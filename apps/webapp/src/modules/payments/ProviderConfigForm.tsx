'use client';

import type { PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  Save,
  TestTube,
} from 'lucide-react';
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
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { describeError, toClientError } from '@/lib/errors';
import {
  formatSavedAt,
  PAYMENTS_STATUS_LABEL,
  PAYMENTS_STATUS_TONE,
  TONE_TEXT_CLASS,
} from '@/modules/payments/format';
import { stripeModeLine } from '@/modules/payments/providerFormModel';
import type { ProviderFieldKey, ProviderFormModel } from '@/modules/payments/providerFormModel';

export type ProviderFormValues =
  | {
      provider: 'polar';
      environment: 'sandbox' | 'production';
      appOrigin: string;
      organizationId: string;
      accessToken?: string;
      webhookSecret?: string;
      productIds: Record<PaymentPlanKey, string>;
    }
  | {
      provider: 'stripe';
      appOrigin: string;
      accountId: string;
      secretKey?: string;
      webhookSecret?: string;
      priceIds: Record<PaymentPlanKey, string>;
    };
export type ProviderAdminConfig =
  | NonNullable<FunctionReturnType<typeof api.system.payments.polar.getConfig>['config']>
  | NonNullable<FunctionReturnType<typeof api.system.payments.stripe.getConfig>['config']>;
type WriteResult = FunctionReturnType<typeof api.system.payments.polar.updateConfig>;
type TestResult = FunctionReturnType<typeof api.system.payments.polar.testConfig>;
type Readiness = 'enabled' | 'disabled' | 'unconfigured';
type Props = {
  model: ProviderFormModel;
  config: ProviderAdminConfig | null;
  webhookUrl: string | null;
  readiness: Readiness;
  isActive: boolean;
  hasNonterminalSubscriptions: boolean;
  onSave: (values: ProviderFormValues, expectedRevision: string | null) => Promise<WriteResult>;
  onTest: (values: ProviderFormValues) => Promise<TestResult>;
  onToggle: (enabled: boolean, expectedRevision: string | null) => Promise<void>;
  onReset: (expectedRevision: string | null) => Promise<WriteResult>;
  onDirtyChange: (dirty: boolean) => void;
};
export type ProviderConfigFormProps = Props;

type Draft = {
  environment: 'sandbox' | 'production';
  appOrigin: string;
  organizationId: string;
  accountId: string;
  accessToken: string;
  secretKey: string;
  webhookSecret: string;
  productIds: Record<PaymentPlanKey, string>;
  priceIds: Record<PaymentPlanKey, string>;
};
const emptyDraft = (): Draft => ({
  environment: 'sandbox',
  appOrigin: '',
  organizationId: '',
  accountId: '',
  accessToken: '',
  secretKey: '',
  webhookSecret: '',
  productIds: { basic: '', pro: '', business: '' },
  priceIds: { basic: '', pro: '', business: '' },
});
const planKeys: PaymentPlanKey[] = ['basic', 'pro', 'business'];

export function ProviderConfigForm(props: Props) {
  const {
    model,
    config,
    webhookUrl,
    isActive,
    hasNonterminalSubscriptions,
    onSave,
    onTest,
    onToggle,
    onReset,
    onDirtyChange,
  } = props;
  const stripe = model.provider === 'stripe';
  const [draft, setDraft] = useState(emptyDraft);
  const [dirty, setDirty] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProviderFieldKey, string>>>({});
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
  const [disableOpen, setDisableOpen] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [focused, setFocused] = useState<Partial<Record<ProviderFieldKey, boolean>>>({});
  const [revealed, setRevealed] = useState<Partial<Record<ProviderFieldKey, boolean>>>({});
  const [secretTouched, setSecretTouched] = useState(false);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const refs = useRef<Partial<Record<ProviderFieldKey, HTMLInputElement | null>>>({});
  const onDirtyChangeRef = useRef(onDirtyChange);
  const switchRef = useRef<HTMLButtonElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  const { copiedKey, failedKey, copy } = useCopyToClipboard();
  const revision = config?.revision ?? null;
  const polarConfig = config?.provider === 'polar' ? config : null;
  const stripeConfig = config?.provider === 'stripe' ? config : null;
  const savedWebhook = !!config && config.hasWebhookSecret;
  const mode = stripeModeLine({
    typedKey: draft.secretKey,
    savedMode: stripeConfig?.environment ?? null,
    touched: secretTouched || saveAttempted,
  });

  useEffect(() => {
    if (dirty) return;
    const next = emptyDraft();
    if (polarConfig)
      Object.assign(next, {
        environment: polarConfig.environment,
        appOrigin: polarConfig.appOrigin,
        organizationId: polarConfig.organizationId,
        productIds: { ...polarConfig.productIds },
      });
    if (stripeConfig)
      Object.assign(next, {
        appOrigin: stripeConfig.appOrigin,
        accountId: stripeConfig.accountId,
        priceIds: { ...stripeConfig.priceIds },
      });
    setDraft(next);
    setFieldErrors({});
  }, [dirty, polarConfig, stripeConfig]);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => onDirtyChangeRef.current(dirty), [dirty]);

  const currentValue = (key: ProviderFieldKey): string => {
    if (key === 'basic' || key === 'pro' || key === 'business')
      return stripe ? draft.priceIds[key] : draft.productIds[key];
    return String(draft[key] ?? '');
  };
  const update = (key: ProviderFieldKey, value: string) => {
    setDraft((current) => {
      if (key === 'basic' || key === 'pro' || key === 'business')
        return stripe
          ? { ...current, priceIds: { ...current.priceIds, [key]: value } }
          : { ...current, productIds: { ...current.productIds, [key]: value } };
      return { ...current, [key]: value };
    });
    setDirty(true);
    if (key === 'secretKey') setSecretTouched(false);
    setFieldErrors((current) => ({ ...current, [key]: undefined }));
    setResult(null);
    setToggleError(null);
  };
  const payload = (): ProviderFormValues =>
    stripe
      ? {
          provider: 'stripe',
          appOrigin: draft.appOrigin.trim(),
          accountId: draft.accountId.trim(),
          ...(draft.secretKey.trim() ? { secretKey: draft.secretKey.trim() } : {}),
          ...(draft.webhookSecret.trim() ? { webhookSecret: draft.webhookSecret.trim() } : {}),
          priceIds: {
            basic: draft.priceIds.basic.trim(),
            pro: draft.priceIds.pro.trim(),
            business: draft.priceIds.business.trim(),
          },
        }
      : {
          provider: 'polar',
          environment: draft.environment,
          appOrigin: draft.appOrigin.trim(),
          organizationId: draft.organizationId.trim(),
          ...(draft.accessToken.trim() ? { accessToken: draft.accessToken.trim() } : {}),
          ...(draft.webhookSecret.trim() ? { webhookSecret: draft.webhookSecret.trim() } : {}),
          productIds: {
            basic: draft.productIds.basic.trim(),
            pro: draft.productIds.pro.trim(),
            business: draft.productIds.business.trim(),
          },
        };
  const savedSecretFor = (key: ProviderFieldKey) =>
    key === 'accessToken'
      ? !!polarConfig?.hasAccessToken
      : key === 'secretKey'
        ? !!stripeConfig?.hasSecretKey
        : key === 'webhookSecret'
          ? savedWebhook
          : false;
  const validate = () => {
    setSaveAttempted(true);
    const errors: Partial<Record<ProviderFieldKey, string>> = {};
    for (const key of model.fieldOrder) {
      if (key === 'secretKey' && stripe && mode.invalid) errors[key] = mode.text;
      else if (!currentValue(key).trim() && !savedSecretFor(key))
        errors[key] = `${model.labels[key]} is required`;
    }
    setFieldErrors(errors);
    const first = model.fieldOrder.find((key) => errors[key]);
    if (first) {
      if (first === 'environment') document.getElementById(model.fieldIds.environment)?.focus();
      else refs.current[first]?.focus();
      return false;
    }
    return true;
  };
  const save = async () => {
    if (pending || !validate()) return;
    setPending(true);
    setResult(null);
    try {
      const saved = await onSave(payload(), revision);
      setDirty(false);
      setDraft((value) => ({ ...value, accessToken: '', secretKey: '', webhookSecret: '' }));
      setResult({
        variant: 'default',
        title: 'Configuration saved',
        message: saved.message || 'Payment configuration saved.',
      });
    } catch (error) {
      const parsed = toClientError(error);
      const fieldMap: Record<string, ProviderFieldKey> = stripe
        ? {
            accountId: 'accountId',
            secretKey: 'secretKey',
            webhookSecret: 'webhookSecret',
            appOrigin: 'appOrigin',
            'priceIds.basic': 'basic',
            'priceIds.pro': 'pro',
            'priceIds.business': 'business',
          }
        : {
            environment: 'environment',
            appOrigin: 'appOrigin',
            organizationId: 'organizationId',
            accessToken: 'accessToken',
            webhookSecret: 'webhookSecret',
            'productIds.basic': 'basic',
            'productIds.pro': 'pro',
            'productIds.business': 'business',
          };
      const field =
        typeof parsed.details.field === 'string' ? fieldMap[parsed.details.field] : undefined;
      const message = describeError(error, {
        fallback: 'Could not save the configuration. Please try again.',
      }).message;
      if (field) {
        setFieldErrors((current) => ({ ...current, [field]: message }));
        refs.current[field]?.focus();
      }
      const conflict = parsed.code === 'CONFLICT';
      setResult({
        variant: 'destructive',
        title: 'Could not save configuration',
        message: conflict
          ? 'This configuration changed in another session. Reload the saved values before saving again.'
          : field
            ? ''
            : message,
        conflict,
      });
    } finally {
      setPending(false);
    }
  };
  const test = async () => {
    if (pending || !validate()) return;
    setPending(true);
    setResult(null);
    try {
      const response = await onTest(payload());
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
  const toggle = async (enabled: boolean): Promise<boolean> => {
    if (togglePendingRef.current) return false;
    togglePendingRef.current = true;
    setTogglePending(true);
    setToggleError(null);
    try {
      await onToggle(enabled, revision);
    } catch (error) {
      const conflict = toClientError(error).code === 'CONFLICT';
      if (conflict) {
        setResult({
          variant: 'destructive',
          title: 'Could not update configuration',
          message:
            'This configuration changed in another session. Reload the saved values before saving again.',
          conflict: true,
        });
        if (!enabled)
          setDisableError(
            'This configuration changed in another session. Reload the saved values before trying again.'
          );
      } else
        setToggleError(
          describeError(error, {
            fallback: 'Could not update payment availability. Please try again.',
          }).message
        );
      return false;
    } finally {
      togglePendingRef.current = false;
      setTogglePending(false);
    }
    return true;
  };
  const reset = async () => {
    setResetError(null);
    try {
      await onReset(revision);
      setResetOpen(false);
      setDraft(emptyDraft());
      setDirty(false);
      setResult({
        variant: 'default',
        title: 'Configuration saved',
        message: 'Payment configuration removed.',
      });
    } catch (error) {
      const conflict = toClientError(error).code === 'CONFLICT';
      if (conflict) {
        const message =
          'This configuration changed in another session. Reload the saved values before saving again.';
        setResetError(message);
        setResult({
          variant: 'destructive',
          title: 'Could not reset configuration',
          message,
          conflict: true,
        });
      } else
        setResetError(
          describeError(error, { fallback: 'Could not reset configuration. Please try again.' })
            .message
        );
    }
  };
  const complete = stripe
    ? !!stripeConfig?.hasSecretKey && !!stripeConfig?.hasWebhookSecret
    : !!polarConfig?.hasAccessToken && !!polarConfig?.hasWebhookSecret;
  const enabled = config?.enabled ?? false;
  const switchHelper = !complete
    ? 'Save a complete configuration before enabling payments.'
    : dirty
      ? 'Save your changes before enabling or disabling payments.'
      : enabled && isActive
        ? `New checkouts and billing management use ${model.label}.`
        : enabled
          ? `${model.label} is not the active provider. Webhooks and billing management still work for ${model.label} subscribers.`
          : isActive
            ? `${model.label} is the active provider but is disabled, so pricing and new checkouts are unavailable.`
            : `${model.label} is off. Webhooks and billing management are paused for its subscribers.`;
  const statusText =
    props.readiness === 'unconfigured' ? 'Not configured' : PAYMENTS_STATUS_LABEL[props.readiness];
  const statusTone = TONE_TEXT_CLASS[PAYMENTS_STATUS_TONE[props.readiness]];
  const helpFor = (key: ProviderFieldKey): string | null => {
    const help: Partial<Record<ProviderFieldKey, string>> = {
      environment: "Sandbox uses Polar's test environment. Production charges real customers.",
      appOrigin: 'The public origin used for checkout and portal return links. No path or query.',
      organizationId: 'Your Polar organization ID.',
      accessToken:
        'Organization access token starting with polar_oat_. Needs organizations:read, products:read, checkouts:write, and customer_sessions:write.',
      webhookSecret: `The whsec_ signing secret from ${model.label}'s webhook settings.`,
      accountId: 'Your Stripe account ID starting with acct_.',
      secretKey: 'Your Stripe secret key. sk_test_ uses sandbox, sk_live_ uses production.',
      basic: stripe
        ? 'The Stripe price ID for this plan. Each plan needs a different monthly USD price.'
        : 'The Polar product ID for this plan. Each plan needs a different monthly product.',
    };
    if (key === 'pro' || key === 'business') return help.basic ?? null;
    return help[key] ?? null;
  };
  const renderField = (key: ProviderFieldKey) => {
    const id = model.fieldIds[key];
    const label = model.labels[key];
    const value = currentValue(key);
    const error = fieldErrors[key];
    const locked =
      !!config?.enabled &&
      ((model.provider === 'polar' && (key === 'environment' || key === 'organizationId')) ||
        (stripe && key === 'accountId'));
    if (key === 'environment')
      return (
        <div key={key} className="space-y-2">
          <Label htmlFor={id}>{label}</Label>
          <Select
            value={draft.environment}
            onValueChange={(v) => update(key, String(v))}
            disabled={locked}
          >
            <SelectTrigger
              id={id}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : `${id}-help`}
              className="w-full sm:w-[200px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sandbox">Sandbox</SelectItem>
              <SelectItem value="production">Production</SelectItem>
            </SelectContent>
          </Select>
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {helpFor(key)}
            {locked ? ' Disable Polar before changing the environment.' : ''}
          </p>
          {error && <FieldError id={id} error={error} />}
        </div>
      );
    const secret = key === 'accessToken' || key === 'secretKey' || key === 'webhookSecret';
    const saved = savedSecretFor(key);
    return (
      <div key={key} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={id}>{label}</Label>
          {secret && saved && (
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
              Configured
            </span>
          )}
        </div>
        <div className={secret ? 'relative' : undefined}>
          <Input
            ref={(node) => {
              refs.current[key] = node;
            }}
            id={id}
            type={secret ? (revealed[key] ? 'text' : 'password') : 'text'}
            value={secret && saved && !focused[key] && !value ? '•'.repeat(32) : value}
            placeholder={
              secret
                ? saved
                  ? 'Enter a new secret (leave empty to keep current)'
                  : key === 'accessToken'
                    ? 'polar_oat_…'
                    : 'whsec_…'
                : undefined
            }
            className={secret ? 'pr-10' : undefined}
            disabled={locked}
            onChange={(event) => update(key, event.target.value)}
            onFocus={() => setFocused((s) => ({ ...s, [key]: true }))}
            onBlur={() => {
              setFocused((s) => ({ ...s, [key]: false }));
              if (key === 'secretKey') setSecretTouched(true);
            }}
            aria-invalid={
              error || (key === 'secretKey' && (secretTouched || saveAttempted) && mode.invalid)
                ? true
                : undefined
            }
            aria-describedby={error ? `${id}-error` : `${id}-help`}
            autoComplete={secret ? 'off' : undefined}
            spellCheck={secret ? false : undefined}
          />
          {secret && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
              onClick={() => setRevealed((s) => ({ ...s, [key]: !s[key] }))}
              tabIndex={-1}
            >
              {revealed[key] ? (
                <EyeOff className="h-4 w-4 text-muted-foreground" />
              ) : (
                <Eye className="h-4 w-4 text-muted-foreground" />
              )}
              <span className="sr-only">{revealed[key] ? `Hide ${label}` : `Show ${label}`}</span>
            </Button>
          )}
        </div>
        {key === 'secretKey' && (
          <p
            id="stripe-mode"
            className={`text-xs ${mode.invalid && (secretTouched || saveAttempted) ? 'text-destructive' : 'text-muted-foreground'}`}
            aria-live="polite"
            role={mode.invalid && (secretTouched || saveAttempted) ? 'alert' : undefined}
          >
            {mode.text}
          </p>
        )}
        {locked && (
          <p className="text-xs text-muted-foreground">
            {key === 'accountId'
              ? 'Disable Stripe before changing the account.'
              : 'Disable Polar before changing the organization ID.'}
          </p>
        )}
        {error ? (
          <FieldError id={id} error={error} />
        ) : (
          helpFor(key) && (
            <p id={`${id}-help`} className="text-xs text-muted-foreground">
              {helpFor(key)}
            </p>
          )
        )}
      </div>
    );
  };
  const planFields = planKeys.map((key) => renderField(key));
  const statusRows = (
    <>
      <StatusRow label="Overall Status" value={statusText} tone={statusTone} />
      <StatusRow
        label={stripe ? 'Mode' : 'Environment'}
        value={
          stripe
            ? stripeConfig?.environment === 'sandbox'
              ? 'Sandbox'
              : stripeConfig
                ? 'Production'
                : 'Not detected'
            : polarConfig?.environment === 'production'
              ? 'Production'
              : polarConfig
                ? 'Sandbox'
                : 'Not configured'
        }
      />
      <StatusRow
        label={stripe ? 'Account' : 'Access token'}
        value={
          stripe
            ? (stripeConfig?.accountId ?? 'Not set')
            : polarConfig?.hasAccessToken
              ? 'Set'
              : 'Not set'
        }
      />
      <StatusRow
        label={stripe ? 'Secret key' : 'Webhook secret'}
        value={
          stripe
            ? stripeConfig?.hasSecretKey
              ? 'Set'
              : 'Not set'
            : polarConfig?.hasWebhookSecret
              ? 'Set'
              : 'Not set'
        }
      />
      {stripe && (
        <StatusRow
          label="Webhook signing secret"
          value={stripeConfig?.hasWebhookSecret ? 'Set' : 'Not set'}
        />
      )}
      <StatusRow label="Last saved" value={config ? formatSavedAt(config.configuredAt) : 'Never'} />
    </>
  );
  const resetBody = `${hasNonterminalSubscriptions ? `${model.label} has active subscribers. Their subscription updates and billing portal stop until you configure and enable ${model.label} again. ` : ''}${isActive ? `${model.label} is the active provider, so pricing and new checkouts become unavailable. ` : ''}This removes the saved ${model.label} values and turns off new ${model.label} checkouts, webhooks, and billing management. It does not cancel subscriptions or customers in ${model.label}, and it does not delete recorded subscription state.`;
  const disableBody = `${hasNonterminalSubscriptions ? `${model.label} has active subscribers. Their subscription updates and billing portal stop until you enable ${model.label} again. ` : ''}${model.label} stops processing new checkouts and stops accepting ${model.label} webhooks and billing portal requests. Existing ${model.label} subscriptions are not canceled. You cannot manage them from this app until you enable ${model.label} again.${isActive ? ` ${model.label} is the active provider, so pricing and new checkouts become unavailable.` : ''}`;
  const handleToggle = (checked: boolean) => (checked ? void toggle(true) : setDisableOpen(true));

  return (
    <div className="space-y-3">
      <Card className={stripe ? 'min-h-[340px] max-h-[420px]' : 'min-h-[320px] max-h-[400px]'}>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label
                htmlFor={`${model.provider}-payments-switch`}
                className="text-base font-medium"
              >
                {model.label} payments
              </Label>
              <p id={`${model.provider}-enabled-help`} className="text-sm text-muted-foreground">
                {switchHelper}
              </p>
            </div>
            <Switch
              ref={switchRef}
              id={`${model.provider}-payments-switch`}
              checked={enabled}
              onCheckedChange={handleToggle}
              disabled={!complete || dirty || pending || togglePending}
              aria-label={`${model.label} payments`}
              aria-describedby={`${model.provider}-enabled-help`}
            />
          </div>
          {toggleError && (
            <p role="alert" className="text-sm text-destructive">
              {toggleError}
            </p>
          )}
          <Separator />
          <dl className="space-y-2 text-sm">{statusRows}</dl>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{model.label} configuration</CardTitle>
          <CardDescription>
            {stripe ? 'Credentials and price mapping' : 'Credentials and product mapping'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {result && (
            <Alert variant={result.variant}>
              <>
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
                        setFieldErrors({});
                        setResult(null);
                      }}
                    >
                      Reload saved values
                    </Button>
                  )}
                </AlertDescription>
              </>
            </Alert>
          )}
          {model.fieldOrder
            .filter((key) => !planKeys.includes(key as PaymentPlanKey))
            .map(renderField)}
          <div className="space-y-3">
            <p className="text-sm font-medium">{model.planGroupLabel}</p>
            <div className="grid gap-4 sm:grid-cols-3">{planFields}</div>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${model.provider}-webhook-url`}>{model.label} webhook URL</Label>
            {webhookUrl ? (
              <CopyValueRow
                id={`${model.provider}-webhook-url`}
                value={webhookUrl}
                copyLabel={`Copy ${model.label} webhook URL`}
                inputLabel={`${model.label} webhook URL`}
                buttonText="Copy"
                isCopied={copiedKey === webhookUrl}
                isFailed={failedKey === webhookUrl}
                onCopy={(value) => void copy(value, value)}
              />
            ) : (
              <Input
                id={`${model.provider}-webhook-url`}
                readOnly
                disabled
                value="Available after the deployment URL is set"
              />
            )}
            <p className="text-xs text-muted-foreground">{model.webhookHelp}</p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row xl:flex-col">
            <Button
              onClick={() => void save()}
              disabled={pending}
              className="w-full sm:w-auto xl:w-full"
            >
              {pending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              {pending ? 'Saving…' : `Save ${model.label} configuration`}
            </Button>
            <Button
              variant="outline"
              onClick={() => void test()}
              disabled={pending}
              className="w-full sm:w-auto xl:w-full"
            >
              {pending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <TestTube className="mr-2 h-4 w-4" />
              )}
              Test {model.label} configuration
            </Button>
            {config && (
              <Button
                ref={resetRef}
                variant="destructive"
                onClick={() => setResetOpen(true)}
                disabled={pending}
                className="w-full sm:w-auto xl:w-full"
              >
                <RotateCcw className="mr-2 h-4 w-4" />
                Reset {model.label} configuration
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <AlertDialog
        open={disableOpen}
        onOpenChange={(open) => {
          setDisableOpen(open);
          if (!open) {
            setDisableError(null);
            requestAnimationFrame(() => switchRef.current?.focus());
          }
        }}
      >
        <AlertDialogContent finalFocus={switchRef} className="max-w-xs sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Disable {model.label} payments?</AlertDialogTitle>
            <AlertDialogDescription>{disableBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {disableError && (
            <p role="alert" className="text-sm text-destructive">
              {disableError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={togglePending} autoFocus>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={togglePending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                void toggle(false).then((success) => {
                  if (success) setDisableOpen(false);
                });
              }}
            >
              {togglePending ? 'Disabling…' : `Disable ${model.label}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
        <AlertDialogContent finalFocus={resetRef} className="max-w-xs sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Reset {model.label} configuration?</AlertDialogTitle>
            <AlertDialogDescription>{resetBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {resetError && (
            <p role="alert" className="text-sm text-destructive">
              {resetError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} autoFocus>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                void reset();
              }}
            >
              {pending ? 'Resetting…' : `Reset ${model.label} configuration`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function FieldError({ id, error }: { id: string; error: string }) {
  return (
    <p role="alert" id={`${id}-error`} className="text-xs text-destructive">
      {error}
    </p>
  );
}
function StatusRow({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <dt className="font-medium">{label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}
