'use client';

import type { PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { describeError, toClientError } from '@/lib/errors';
import { ProviderConfigurationCard } from '@/modules/payments/ProviderConfigurationCard';
import { ProviderConfirmationDialogs } from '@/modules/payments/ProviderConfirmationDialogs';
import { ProviderFieldEntry } from '@/modules/payments/ProviderFieldEntry';
import { stripeModeLine } from '@/modules/payments/providerFormModel';
import type { ProviderFieldKey, ProviderFormModel } from '@/modules/payments/providerFormModel';
import { ProviderStatusCard } from '@/modules/payments/ProviderStatusCard';
import { ProviderStatusRows } from '@/modules/payments/ProviderStatusRows';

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
type FormResult = {
  variant: 'default' | 'destructive';
  title: string;
  message: string;
  issues?: string[];
  conflict?: boolean;
} | null;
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

async function toggleProvider(input: {
  enabled: boolean;
  revision: string | null;
  onToggle: Props['onToggle'];
  pendingRef: MutableRefObject<boolean>;
  setPending: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setDisableError: Dispatch<SetStateAction<string | null>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
}): Promise<boolean> {
  if (input.pendingRef.current) return false;
  input.pendingRef.current = true;
  input.setPending(true);
  input.setError(null);
  try {
    await input.onToggle(input.enabled, input.revision);
  } catch (error) {
    if (toClientError(error).code === 'CONFLICT') {
      input.setResult({
        variant: 'destructive',
        title: 'Could not update configuration',
        message:
          'This configuration changed in another session. Reload the saved values before saving again.',
        conflict: true,
      });
      if (!input.enabled)
        input.setDisableError(
          'This configuration changed in another session. Reload the saved values before trying again.'
        );
    } else {
      input.setError(
        describeError(error, {
          fallback: 'Could not update payment availability. Please try again.',
        }).message
      );
    }
    return false;
  } finally {
    input.pendingRef.current = false;
    input.setPending(false);
  }
  return true;
}

async function resetProvider(input: {
  revision: string | null;
  onReset: Props['onReset'];
  setError: Dispatch<SetStateAction<string | null>>;
  setOpen: Dispatch<SetStateAction<boolean>>;
  setDraft: Dispatch<SetStateAction<Draft>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
}): Promise<void> {
  input.setError(null);
  try {
    await input.onReset(input.revision);
    input.setOpen(false);
    input.setDraft(emptyDraft());
    input.setDirty(false);
    input.setResult({
      variant: 'default',
      title: 'Configuration saved',
      message: 'Payment configuration removed.',
    });
  } catch (error) {
    if (toClientError(error).code === 'CONFLICT') {
      const message =
        'This configuration changed in another session. Reload the saved values before saving again.';
      input.setError(message);
      input.setResult({
        variant: 'destructive',
        title: 'Could not reset configuration',
        message,
        conflict: true,
      });
    } else {
      input.setError(
        describeError(error, { fallback: 'Could not reset configuration. Please try again.' })
          .message
      );
    }
  }
}

async function saveConfiguration(input: {
  pending: boolean;
  validate: () => boolean;
  payload: () => ProviderFormValues;
  revision: string | null;
  stripe: boolean;
  onSave: Props['onSave'];
  setPending: Dispatch<SetStateAction<boolean>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setDraft: Dispatch<SetStateAction<Draft>>;
  setFieldErrors: Dispatch<SetStateAction<Partial<Record<ProviderFieldKey, string>>>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
  refs: MutableRefObject<Partial<Record<ProviderFieldKey, HTMLInputElement | null>>>;
}): Promise<void> {
  if (input.pending || !input.validate()) return;
  input.setPending(true);
  input.setResult(null);
  try {
    const saved = await input.onSave(input.payload(), input.revision);
    input.setDirty(false);
    input.setDraft((value) => ({ ...value, accessToken: '', secretKey: '', webhookSecret: '' }));
    input.setResult({
      variant: 'default',
      title: 'Configuration saved',
      message: saved.message || 'Payment configuration saved.',
    });
  } catch (error) {
    const parsed = toClientError(error);
    const fieldMap: Record<string, ProviderFieldKey> = input.stripe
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
      input.setFieldErrors((current) => ({ ...current, [field]: message }));
      input.refs.current[field]?.focus();
    }
    const conflict = parsed.code === 'CONFLICT';
    input.setResult({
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
    input.setPending(false);
  }
}

async function testConfiguration(input: {
  pending: boolean;
  validate: () => boolean;
  payload: () => ProviderFormValues;
  onTest: Props['onTest'];
  setPending: Dispatch<SetStateAction<boolean>>;
  setResult: Dispatch<SetStateAction<FormResult>>;
}): Promise<void> {
  if (input.pending || !input.validate()) return;
  input.setPending(true);
  input.setResult(null);
  try {
    const response = await input.onTest(input.payload());
    input.setResult({
      variant: response.success ? 'default' : 'destructive',
      title: response.success ? 'Configuration test passed' : 'Configuration test failed',
      message: response.message,
      issues: response.success ? undefined : response.details.issues,
    });
  } catch (error) {
    input.setResult({
      variant: 'destructive',
      title: 'Configuration test failed',
      message: describeError(error, {
        fallback: 'Could not test the configuration. Please try again.',
      }).message,
    });
  } finally {
    input.setPending(false);
  }
}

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
  const [result, setResult] = useState<FormResult>(null);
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
  const fieldLabel = (key: ProviderFieldKey): string => {
    const label = model.labels[key];
    if (label === undefined) throw new Error(`Missing ${model.provider} field label: ${key}`);
    return label;
  };
  const fieldId = (key: ProviderFieldKey): string => {
    const id = model.fieldIds[key];
    if (id === undefined) throw new Error(`Missing ${model.provider} field ID: ${key}`);
    return id;
  };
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
        errors[key] = `${fieldLabel(key)} is required`;
    }
    setFieldErrors(errors);
    const first = model.fieldOrder.find((key) => errors[key]);
    if (first) {
      if (first === 'environment') document.getElementById(fieldId(first))?.focus();
      else refs.current[first]?.focus();
      return false;
    }
    return true;
  };
  const save = () =>
    saveConfiguration({
      pending,
      validate,
      payload,
      revision,
      stripe,
      onSave,
      setPending,
      setDirty,
      setDraft,
      setFieldErrors,
      setResult,
      refs,
    });
  const test = () =>
    testConfiguration({ pending, validate, payload, onTest, setPending, setResult });
  const toggle = (enabled: boolean) =>
    toggleProvider({
      enabled,
      revision,
      onToggle,
      pendingRef: togglePendingRef,
      setPending: setTogglePending,
      setError: setToggleError,
      setDisableError,
      setResult,
    });
  const reset = () =>
    resetProvider({
      revision,
      onReset,
      setError: setResetError,
      setOpen: setResetOpen,
      setDraft,
      setDirty,
      setResult,
    });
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
  const renderField = (key: ProviderFieldKey) => (
    <ProviderFieldEntry
      key={key}
      fieldKey={key}
      model={model}
      value={currentValue(key)}
      error={fieldErrors[key]}
      enabled={enabled}
      saved={savedSecretFor(key)}
      focused={!!focused[key]}
      revealed={!!revealed[key]}
      modeText={mode.text}
      modeInvalid={mode.invalid && (secretTouched || saveAttempted)}
      savedMode={stripeConfig?.environment ?? null}
      savedAccount={stripeConfig?.accountId ?? null}
      secretKey={draft.secretKey}
      onUpdate={update}
      onInputRef={(field, node) => {
        refs.current[field] = node;
      }}
      onFocus={(field) => setFocused((state) => ({ ...state, [field]: true }))}
      onBlur={(field) => {
        setFocused((state) => ({ ...state, [field]: false }));
        if (field === 'secretKey') setSecretTouched(true);
      }}
      onReveal={(field) => setRevealed((state) => ({ ...state, [field]: !state[field] }))}
    />
  );
  const planFields = planKeys.map((key) => renderField(key));
  const resetBody = `${hasNonterminalSubscriptions ? `${model.label} has active subscribers. Their subscription updates and billing portal stop until you configure and enable ${model.label} again. ` : ''}${isActive ? `${model.label} is the active provider, so pricing and new checkouts become unavailable. ` : ''}This removes the saved ${model.label} values and turns off new ${model.label} checkouts, webhooks, and billing management. It does not cancel subscriptions or customers in ${model.label}, and it does not delete recorded subscription state.`;
  const disableBody = `${hasNonterminalSubscriptions ? `${model.label} has active subscribers. Their subscription updates and billing portal stop until you enable ${model.label} again. ` : ''}${model.label} stops processing new checkouts and stops accepting ${model.label} webhooks and billing portal requests. Existing ${model.label} subscriptions are not canceled. You cannot manage them from this app until you enable ${model.label} again.${isActive ? ` ${model.label} is the active provider, so pricing and new checkouts become unavailable.` : ''}`;
  const handleToggle = (checked: boolean) => (checked ? void toggle(true) : setDisableOpen(true));

  return (
    <div className="space-y-3">
      <ProviderStatusCard
        provider={model.provider}
        label={model.label}
        stripe={stripe}
        enabled={enabled}
        complete={complete}
        dirty={dirty}
        pending={pending}
        togglePending={togglePending}
        switchHelper={switchHelper}
        toggleError={toggleError}
        switchRef={switchRef}
        statusRows={<ProviderStatusRows config={config} readiness={props.readiness} />}
        onToggle={handleToggle}
      />
      <ProviderConfigurationCard
        model={model}
        result={result}
        pending={pending}
        configured={!!config}
        webhookUrl={webhookUrl}
        copiedKey={copiedKey}
        failedKey={failedKey}
        nonPlanFields={model.fieldOrder
          .filter((key) => !planKeys.includes(key as PaymentPlanKey))
          .map(renderField)}
        planFields={planFields}
        resetRef={resetRef}
        onSave={() => {
          void save();
        }}
        onTest={() => {
          void test();
        }}
        onResetClick={() => setResetOpen(true)}
        onReload={() => {
          setDirty(false);
          setFieldErrors({});
          setResult(null);
        }}
        onCopy={(value) => {
          void copy(value, value);
        }}
      />
      <ProviderConfirmationDialogs
        label={model.label}
        disableBody={disableBody}
        resetBody={resetBody}
        disableOpen={disableOpen}
        resetOpen={resetOpen}
        disableError={disableError}
        resetError={resetError}
        togglePending={togglePending}
        pending={pending}
        switchRef={switchRef}
        resetRef={resetRef}
        onDisableOpenChange={(open) => {
          setDisableOpen(open);
          if (!open) {
            setDisableError(null);
            requestAnimationFrame(() => switchRef.current?.focus());
          }
        }}
        onResetOpenChange={(open) => {
          setResetOpen(open);
          if (!open) {
            setResetError(null);
            requestAnimationFrame(() => resetRef.current?.focus());
          }
        }}
        onDisable={() => {
          void toggle(false).then((success) => {
            if (success) setDisableOpen(false);
          });
        }}
        onReset={() => {
          void reset();
        }}
      />
    </div>
  );
}
