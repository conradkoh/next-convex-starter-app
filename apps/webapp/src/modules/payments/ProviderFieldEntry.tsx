'use client';

import { ProviderField } from '@/modules/payments/ProviderField';
import type { ProviderFieldKey, ProviderFormModel } from '@/modules/payments/providerFormModel';

type Props = {
  fieldKey: ProviderFieldKey;
  model: ProviderFormModel;
  value: string;
  error?: string;
  enabled: boolean;
  saved: boolean;
  focused: boolean;
  revealed: boolean;
  modeText: string;
  modeInvalid: boolean;
  savedMode: 'sandbox' | 'production' | null;
  savedAccount: string | null;
  secretKey: string;
  onUpdate: (key: ProviderFieldKey, value: string) => void;
  onInputRef: (key: ProviderFieldKey, node: HTMLInputElement | null) => void;
  onFocus: (key: ProviderFieldKey) => void;
  onBlur: (key: ProviderFieldKey) => void;
  onReveal: (key: ProviderFieldKey) => void;
};

function fieldValue(
  values: Partial<Record<ProviderFieldKey, string>>,
  key: ProviderFieldKey,
  provider: string
) {
  const value = values[key];
  if (value === undefined) throw new Error(`Missing ${provider} field value: ${key}`);
  return value;
}

function fieldHelp(
  key: ProviderFieldKey,
  provider: 'polar' | 'stripe',
  label: string
): string | null {
  const help: Partial<Record<ProviderFieldKey, string>> = {
    environment: "Sandbox uses Polar's test environment. Production charges real customers.",
    appOrigin: 'The public origin used for checkout and portal return links. No path or query.',
    organizationId: 'Your Polar organization ID.',
    accessToken:
      'Organization access token starting with polar_oat_. Needs organizations:read, products:read, checkouts:write, and customer_sessions:write.',
    webhookSecret: `The whsec_ signing secret from ${label}'s webhook settings.`,
    accountId: 'Your Stripe account ID starting with acct_.',
    secretKey: 'Your Stripe secret key. sk_test_ uses sandbox, sk_live_ uses production.',
    basic:
      provider === 'stripe'
        ? 'The Stripe price ID for this plan. Each plan needs a different monthly USD price.'
        : 'The Polar product ID for this plan. Each plan needs a different monthly product.',
  };
  return key === 'pro' || key === 'business' ? (help.basic ?? null) : (help[key] ?? null);
}

export function ProviderFieldEntry(props: Props) {
  const {
    fieldKey,
    model,
    value,
    error,
    enabled,
    saved,
    focused,
    revealed,
    modeText,
    modeInvalid,
    savedMode,
    savedAccount,
    secretKey,
    onUpdate,
    onInputRef,
    onFocus,
    onBlur,
    onReveal,
  } = props;
  const id = fieldValue(model.fieldIds, fieldKey, model.provider);
  const label = fieldValue(model.labels, fieldKey, model.provider);
  const locked =
    enabled &&
    ((model.provider === 'polar' &&
      (fieldKey === 'environment' || fieldKey === 'organizationId')) ||
      (model.provider === 'stripe' && fieldKey === 'accountId'));
  const modeWarning =
    fieldKey === 'secretKey' &&
    enabled &&
    savedMode &&
    modeText.includes('Detected mode:') &&
    ((savedMode === 'sandbox' && modeText.includes('Production')) ||
      (savedMode === 'production' && modeText.includes('Sandbox')));
  const accountKeyWarning =
    fieldKey === 'accountId' &&
    savedAccount !== null &&
    value.trim() !== savedAccount &&
    !secretKey.trim();
  const secret =
    fieldKey === 'accessToken' || fieldKey === 'secretKey' || fieldKey === 'webhookSecret';
  return (
    <ProviderField
      fieldKey={fieldKey}
      id={id}
      label={label}
      value={value}
      error={error}
      locked={locked}
      help={fieldHelp(fieldKey, model.provider, model.label)}
      secret={secret}
      saved={saved}
      focused={focused}
      revealed={revealed}
      modeText={modeText}
      modeInvalid={modeInvalid}
      showModeWarning={!!modeWarning}
      showAccountKeyWarning={!!accountKeyWarning}
      inputRef={(node) => onInputRef(fieldKey, node)}
      onUpdate={onUpdate}
      onFocus={onFocus}
      onBlur={onBlur}
      onReveal={onReveal}
    />
  );
}
