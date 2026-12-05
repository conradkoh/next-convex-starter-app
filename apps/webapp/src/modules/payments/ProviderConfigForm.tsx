'use client';

import type { PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';
import type { ReactNode } from 'react';

import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { ProviderConfigurationCard } from '@/modules/payments/ProviderConfigurationCard';
import { ProviderConfirmationDialogs } from '@/modules/payments/ProviderConfirmationDialogs';
import { ProviderFieldEntry } from '@/modules/payments/ProviderFieldEntry';
import type { ProviderFieldKey, ProviderFormModel } from '@/modules/payments/providerFormModel';
import { ProviderStatusCard } from '@/modules/payments/ProviderStatusCard';
import { ProviderStatusRows } from '@/modules/payments/ProviderStatusRows';
import { useProviderConfigActions } from '@/modules/payments/useProviderConfigActions';
import { useProviderConfigFormState } from '@/modules/payments/useProviderConfigFormState';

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
export type Props = {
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

export type Draft = {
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
export type FormResult = {
  variant: 'default' | 'destructive';
  title: string;
  message: string;
  issues?: string[];
  conflict?: boolean;
} | null;
const planKeys: PaymentPlanKey[] = ['basic', 'pro', 'business'];

export function ProviderConfigForm(props: Props) {
  const { model, onSave, onTest, onToggle, onReset } = props;
  const state = useProviderConfigFormState(props);
  const { saveConfiguration, testConfiguration, toggleProvider, resetProvider } =
    useProviderConfigActions();
  const {
    stripe,
    draft,
    setDraft,
    setDirty,
    fieldErrors,
    setFieldErrors,
    setResult,
    pending,
    setPending,
    setTogglePending,
    togglePendingRef,
    setToggleError,
    setDisableError,
    setResetOpen,
    setResetError,
    focused,
    setFocused,
    revealed,
    setRevealed,
    secretTouched,
    setSecretTouched,
    saveAttempted,
    refs,
    revision,
    stripeConfig,
    mode,
    currentValue,
    savedSecretFor,
    update,
    payload,
    validate,
    enabled,
  } = state;
  const { copiedKey, failedKey, copy } = useCopyToClipboard();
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
  const toggle = (next: boolean) =>
    toggleProvider({
      enabled: next,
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
      onFocus={(field) => setFocused((value) => ({ ...value, [field]: true }))}
      onBlur={(field) => {
        setFocused((value) => ({ ...value, [field]: false }));
        if (field === 'secretKey') setSecretTouched(true);
      }}
      onReveal={(field) => setRevealed((value) => ({ ...value, [field]: !value[field] }))}
    />
  );
  const planFields = (['basic', 'pro', 'business'] as const).map(renderField);
  return (
    <ProviderConfigFormPanels
      props={props}
      state={state}
      renderField={renderField}
      planFields={planFields}
      copiedKey={copiedKey}
      failedKey={failedKey}
      onSave={() => void save()}
      onTest={() => void test()}
      onToggle={toggle}
      onReset={() => void reset()}
      onCopy={(value) => void copy(value, value)}
    />
  );
}

type ProviderConfigFormPanelsProps = {
  props: Props;
  state: ReturnType<typeof useProviderConfigFormState>;
  renderField: (key: ProviderFieldKey) => ReactNode;
  planFields: ReactNode[];
  copiedKey: string | null;
  failedKey: string | null;
  onSave: () => void;
  onTest: () => void;
  onToggle: (enabled: boolean) => Promise<boolean>;
  onReset: () => void;
  onCopy: (value: string) => void;
};

function ProviderConfigFormPanels({
  props,
  state,
  renderField,
  planFields,
  copiedKey,
  failedKey,
  onSave,
  onTest,
  onToggle,
  onReset,
  onCopy,
}: ProviderConfigFormPanelsProps) {
  const { model, config, webhookUrl } = props;
  const {
    stripe,
    dirty,
    setFieldErrors,
    setResult,
    result,
    pending,
    setDirty,
    togglePending,
    toggleError,
    disableOpen,
    setDisableOpen,
    disableError,
    setDisableError,
    resetOpen,
    setResetOpen,
    resetError,
    setResetError,
    switchRef,
    resetRef,
    complete,
    enabled,
    switchHelper,
  } = state;
  const resetBody = `${props.hasNonterminalSubscriptions ? `${model.label} has active subscribers. Their subscription updates and billing portal stop until you configure and enable ${model.label} again. ` : ''}${props.isActive ? `${model.label} is the active provider, so pricing and new checkouts become unavailable. ` : ''}This removes the saved ${model.label} values and turns off new ${model.label} checkouts, webhooks, and billing management. It does not cancel subscriptions or customers in ${model.label}, and it does not delete recorded subscription state.`;
  const disableBody = `${props.hasNonterminalSubscriptions ? `${model.label} has active subscribers. Their subscription updates and billing portal stop until you enable ${model.label} again. ` : ''}${model.label} stops processing new checkouts and stops accepting ${model.label} webhooks and billing portal requests. Existing ${model.label} subscriptions are not canceled. You cannot manage them from this app until you enable ${model.label} again.${props.isActive ? ` ${model.label} is the active provider, so pricing and new checkouts become unavailable.` : ''}`;
  const handleToggle = (checked: boolean) => (checked ? void onToggle(true) : setDisableOpen(true));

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
        onSave={onSave}
        onTest={onTest}
        onResetClick={() => setResetOpen(true)}
        onReload={() => {
          setDirty(false);
          setFieldErrors({});
          setResult(null);
        }}
        onCopy={onCopy}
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
          void onToggle(false).then((success) => {
            if (success) setDisableOpen(false);
          });
        }}
        onReset={() => {
          onReset();
        }}
      />
    </div>
  );
}
