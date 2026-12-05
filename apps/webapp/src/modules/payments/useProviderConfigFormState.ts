'use client';

import { useEffect, useRef, useState } from 'react';

import type {
  Draft,
  FormResult,
  ProviderAdminConfig,
  ProviderConfigFormProps,
  ProviderFormValues,
} from './ProviderConfigForm';
import { stripeModeLine } from './providerFormModel';
import type { ProviderFieldKey, ProviderFormModel } from './providerFormModel';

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

function isPlanField(key: ProviderFieldKey): key is 'basic' | 'pro' | 'business' {
  return key === 'basic' || key === 'pro' || key === 'business';
}

function readDraftValue(draft: Draft, key: ProviderFieldKey, stripe: boolean): string {
  if (isPlanField(key)) return stripe ? draft.priceIds[key] : draft.productIds[key];
  return String(draft[key] ?? '');
}

function readSavedSecret(
  key: ProviderFieldKey,
  polar: Extract<ProviderAdminConfig, { provider: 'polar' }> | null,
  stripe: Extract<ProviderAdminConfig, { provider: 'stripe' }> | null,
  savedWebhook: boolean
): boolean {
  if (key === 'accessToken') return !!polar?.hasAccessToken;
  if (key === 'secretKey') return !!stripe?.hasSecretKey;
  return key === 'webhookSecret' && savedWebhook;
}

function buildProviderPayload(draft: Draft, stripe: boolean): ProviderFormValues {
  if (stripe)
    return {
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
    };
  return {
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
}

function savedProviderDraft(
  polar: Extract<ProviderAdminConfig, { provider: 'polar' }> | null,
  stripe: Extract<ProviderAdminConfig, { provider: 'stripe' }> | null
): Draft {
  const next = emptyDraft();
  if (polar)
    Object.assign(next, {
      environment: polar.environment,
      appOrigin: polar.appOrigin,
      organizationId: polar.organizationId,
      productIds: { ...polar.productIds },
    });
  if (stripe)
    Object.assign(next, {
      appOrigin: stripe.appOrigin,
      accountId: stripe.accountId,
      priceIds: { ...stripe.priceIds },
    });
  return next;
}

function providerConfigs(config: ProviderAdminConfig | null) {
  return {
    polar: config?.provider === 'polar' ? config : null,
    stripe: config?.provider === 'stripe' ? config : null,
    savedWebhook: !!config && config.hasWebhookSecret,
  };
}

function providerFormComplete(
  stripe: boolean,
  polar: Extract<ProviderAdminConfig, { provider: 'polar' }> | null,
  stripeConfig: Extract<ProviderAdminConfig, { provider: 'stripe' }> | null
) {
  if (stripe) return !!stripeConfig?.hasSecretKey && !!stripeConfig?.hasWebhookSecret;
  return !!polar?.hasAccessToken && !!polar?.hasWebhookSecret;
}

function updateFormState(input: {
  key: ProviderFieldKey;
  value: string;
  stripe: boolean;
  setDraft: (updater: (current: Draft) => Draft) => void;
  setDirty: (dirty: boolean) => void;
  setSecretTouched: (touched: boolean) => void;
  setFieldErrors: (
    updater: (
      current: Partial<Record<ProviderFieldKey, string>>
    ) => Partial<Record<ProviderFieldKey, string>>
  ) => void;
  setResult: (result: FormResult) => void;
  setToggleError: (error: string | null) => void;
}) {
  input.setDraft((current) => updateDraftValue(current, input.key, input.value, input.stripe));
  input.setDirty(true);
  if (input.key === 'secretKey') input.setSecretTouched(false);
  input.setFieldErrors((current) => ({ ...current, [input.key]: undefined }));
  input.setResult(null);
  input.setToggleError(null);
}

function syncSavedFormState(
  dirty: boolean,
  polar: Extract<ProviderAdminConfig, { provider: 'polar' }> | null,
  stripe: Extract<ProviderAdminConfig, { provider: 'stripe' }> | null,
  setDraft: (draft: Draft) => void,
  setFieldErrors: (errors: Partial<Record<ProviderFieldKey, string>>) => void
) {
  if (dirty) return;
  setDraft(savedProviderDraft(polar, stripe));
  setFieldErrors({});
}

function updateDraftValue(
  draft: Draft,
  key: ProviderFieldKey,
  value: string,
  stripe: boolean
): Draft {
  if (!isPlanField(key)) return { ...draft, [key]: value };
  return stripe
    ? { ...draft, priceIds: { ...draft.priceIds, [key]: value } }
    : { ...draft, productIds: { ...draft.productIds, [key]: value } };
}

function fieldValidationError(
  key: ProviderFieldKey,
  modeInvalid: boolean,
  modeText: string,
  value: string,
  saved: boolean,
  label: string
): string | undefined {
  if (key === 'secretKey' && modeInvalid) return modeText;
  if (!value.trim() && !saved) return `${label} is required`;
  return undefined;
}

function validateProviderFields(input: {
  model: ProviderFormModel;
  stripe: boolean;
  mode: { text: string; invalid: boolean };
  currentValue: (key: ProviderFieldKey) => string;
  savedSecretFor: (key: ProviderFieldKey) => boolean;
  setFieldErrors: (errors: Partial<Record<ProviderFieldKey, string>>) => void;
  setSaveAttempted: (value: boolean) => void;
  refs: { current: Partial<Record<ProviderFieldKey, HTMLInputElement | null>> };
}) {
  input.setSaveAttempted(true);
  const errors: Partial<Record<ProviderFieldKey, string>> = {};
  for (const key of input.model.fieldOrder) {
    const message = fieldValidationError(
      key,
      input.stripe && input.mode.invalid,
      input.mode.text,
      input.currentValue(key),
      input.savedSecretFor(key),
      input.model.labels[key] ?? key
    );
    if (message) errors[key] = message;
  }
  input.setFieldErrors(errors);
  const first = input.model.fieldOrder.find((key) => errors[key]);
  if (!first) return true;
  if (first === 'environment') document.getElementById(input.model.fieldIds[first] ?? '')?.focus();
  else input.refs.current[first]?.focus();
  return false;
}

export function useProviderConfigFormState(
  props: Pick<ProviderConfigFormProps, 'model' | 'config' | 'onDirtyChange' | 'isActive'>
) {
  const { model, config, onDirtyChange, isActive } = props;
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
  const revision = config?.revision ?? null;
  const { polar: polarConfig, stripe: stripeConfig, savedWebhook } = providerConfigs(config);
  const mode = stripeModeLine({
    typedKey: draft.secretKey,
    savedMode: stripeConfig?.environment ?? null,
    touched: secretTouched || saveAttempted,
  });

  useEffect(() => {
    syncSavedFormState(dirty, polarConfig, stripeConfig, setDraft, setFieldErrors);
  }, [dirty, polarConfig, stripeConfig]);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => onDirtyChangeRef.current(dirty), [dirty]);

  const currentValue = (key: ProviderFieldKey) => readDraftValue(draft, key, stripe);
  const savedSecretFor = (key: ProviderFieldKey) =>
    readSavedSecret(key, polarConfig, stripeConfig, savedWebhook);
  const update = (key: ProviderFieldKey, value: string) =>
    updateFormState({
      key,
      value,
      stripe,
      setDraft,
      setDirty,
      setSecretTouched,
      setFieldErrors,
      setResult,
      setToggleError,
    });
  const payload = () => buildProviderPayload(draft, stripe);
  const validate = () =>
    validateProviderFields({
      model,
      stripe,
      mode,
      currentValue,
      savedSecretFor,
      setFieldErrors,
      setSaveAttempted,
      refs,
    });
  const complete = providerFormComplete(stripe, polarConfig, stripeConfig);
  const enabled = config?.enabled ?? false;
  const switchHelper = getSwitchHelper(complete, dirty, enabled, props.model.label, isActive);
  return {
    stripe,
    draft,
    setDraft,
    dirty,
    setDirty,
    fieldErrors,
    setFieldErrors,
    result,
    setResult,
    pending,
    setPending,
    togglePending,
    setTogglePending,
    togglePendingRef,
    toggleError,
    setToggleError,
    disableOpen,
    setDisableOpen,
    disableError,
    setDisableError,
    resetOpen,
    setResetOpen,
    resetError,
    setResetError,
    focused,
    setFocused,
    revealed,
    setRevealed,
    secretTouched,
    setSecretTouched,
    saveAttempted,
    refs,
    switchRef,
    resetRef,
    revision,
    polarConfig,
    stripeConfig,
    savedWebhook,
    mode,
    currentValue,
    savedSecretFor,
    update,
    payload,
    validate,
    complete,
    enabled,
    switchHelper,
  };
}

function getSwitchHelper(
  complete: boolean,
  dirty: boolean,
  enabled: boolean,
  label: string,
  isActive: boolean
) {
  if (!complete) return 'Save a complete configuration before enabling payments.';
  if (dirty) return 'Save your changes before enabling or disabling payments.';
  if (enabled && isActive) return `New checkouts and billing management use ${label}.`;
  if (enabled)
    return `${label} is not the active provider. Webhooks and billing management still work for ${label} subscribers.`;
  if (isActive)
    return `${label} is the active provider but is disabled, so pricing and new checkouts are unavailable.`;
  return `${label} is off. Webhooks and billing management are paused for its subscribers.`;
}
