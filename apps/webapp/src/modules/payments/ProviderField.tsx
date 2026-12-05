'use client';

import { Eye, EyeOff } from 'lucide-react';
import type { RefCallback } from 'react';

import { FieldError } from './ProviderFieldError';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SECRET_FIELDS } from '@/modules/payments/providerFormModel';
import type { ProviderFieldKey } from '@/modules/payments/providerFormModel';

type Props = {
  fieldKey: ProviderFieldKey;
  id: string;
  label: string;
  value: string;
  error?: string;
  locked: boolean;
  help: string | null;
  secret: boolean;
  saved: boolean;
  focused: boolean;
  revealed: boolean;
  modeText: string;
  modeInvalid: boolean;
  showModeWarning: boolean;
  showAccountKeyWarning: boolean;
  inputRef: RefCallback<HTMLInputElement>;
  onUpdate: (key: ProviderFieldKey, value: string) => void;
  onFocus: (key: ProviderFieldKey) => void;
  onBlur: (key: ProviderFieldKey) => void;
  onReveal: (key: ProviderFieldKey) => void;
};

export function EnvironmentProviderField({
  fieldKey,
  id,
  label,
  value,
  error,
  locked,
  help,
  onUpdate,
}: Props) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={value}
        onValueChange={(next) => onUpdate(fieldKey, String(next))}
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
        {help}
        {locked ? ' Disable Polar before changing the environment.' : ''}
      </p>
      {error && <FieldError id={id} error={error} />}
    </div>
  );
}

export function TextProviderField({
  fieldKey: key,
  id,
  label,
  value,
  error,
  locked,
  help,
  secret,
  saved,
  focused,
  revealed,
  modeText,
  modeInvalid,
  showModeWarning,
  showAccountKeyWarning,
  inputRef,
  onUpdate,
  onFocus,
  onBlur,
  onReveal,
}: Props) {
  const inputAttributes = textInputAttributes({
    fieldKey: key,
    id,
    value,
    saved,
    focused,
    revealed,
  });
  return (
    <div className="space-y-2">
      <TextFieldLabel id={id} label={label} secret={secret} saved={saved} />
      <TextFieldInput
        fieldKey={key}
        id={id}
        label={label}
        value={value}
        error={error}
        locked={locked}
        secret={secret}
        saved={saved}
        revealed={revealed}
        modeInvalid={modeInvalid}
        inputRef={inputRef}
        inputAttributes={inputAttributes}
        onUpdate={onUpdate}
        onFocus={onFocus}
        onBlur={onBlur}
        onReveal={onReveal}
      />
      <TextFieldNotices
        fieldKey={key}
        modeText={modeText}
        modeInvalid={modeInvalid}
        showModeWarning={showModeWarning}
        showAccountKeyWarning={showAccountKeyWarning}
        locked={locked}
      />
      <TextFieldHelp id={id} help={help} error={error} />
    </div>
  );
}

type TextInputAttributes = {
  type: 'text' | 'password';
  value: string;
  placeholder?: string;
  autoComplete?: 'off';
  spellCheck?: boolean;
  className?: string;
};

function textInputAttributes(
  input: Pick<Props, 'fieldKey' | 'id' | 'value' | 'saved' | 'focused' | 'revealed'>
): TextInputAttributes {
  const secret = SECRET_FIELDS.has(input.fieldKey);
  return {
    type: inputType(secret, input.revealed),
    value: inputValue(secret, input),
    placeholder: inputPlaceholder(secret, input.fieldKey, input.saved),
    autoComplete: secret ? 'off' : undefined,
    spellCheck: secret ? false : undefined,
    className: secret ? 'pr-10' : undefined,
  };
}

function inputType(secret: boolean, revealed: boolean): 'text' | 'password' {
  if (!secret || revealed) return 'text';
  return 'password';
}

function inputValue(secret: boolean, input: Pick<Props, 'value' | 'saved' | 'focused'>): string {
  if (secret && input.saved && !input.focused && !input.value) return '•'.repeat(32);
  return input.value;
}

function inputPlaceholder(
  secret: boolean,
  key: ProviderFieldKey,
  saved: boolean
): string | undefined {
  if (!secret) return undefined;
  if (saved) return 'Enter a new secret (leave empty to keep current)';
  return key === 'accessToken' ? 'polar_oat_…' : 'whsec_…';
}

function TextFieldLabel({
  id,
  label,
  secret,
  saved,
}: Pick<Props, 'id' | 'label' | 'secret' | 'saved'>) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={id}>{label}</Label>
      {secret && saved && (
        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
          Configured
        </span>
      )}
    </div>
  );
}

function TextFieldInput(
  props: Pick<
    Props,
    | 'fieldKey'
    | 'id'
    | 'label'
    | 'value'
    | 'error'
    | 'locked'
    | 'secret'
    | 'saved'
    | 'revealed'
    | 'inputRef'
    | 'onUpdate'
    | 'onFocus'
    | 'onBlur'
    | 'onReveal'
    | 'modeInvalid'
  > & { inputAttributes: TextInputAttributes }
) {
  const {
    fieldKey,
    id,
    label,
    error,
    locked,
    secret,
    revealed,
    inputRef,
    onUpdate,
    onFocus,
    onBlur,
    onReveal,
    inputAttributes,
  } = props;
  return (
    <div className={secret ? 'relative' : undefined}>
      <Input
        ref={inputRef}
        id={id}
        {...inputAttributes}
        disabled={locked}
        onChange={(event) => onUpdate(fieldKey, event.target.value)}
        onFocus={() => onFocus(fieldKey)}
        onBlur={() => onBlur(fieldKey)}
        aria-invalid={error || (fieldKey === 'secretKey' && props.modeInvalid) ? true : undefined}
        aria-describedby={error ? `${id}-error` : `${id}-help`}
      />
      {secret && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
          onClick={() => onReveal(fieldKey)}
          tabIndex={-1}
        >
          {revealed ? (
            <EyeOff className="h-4 w-4 text-muted-foreground" />
          ) : (
            <Eye className="h-4 w-4 text-muted-foreground" />
          )}
          <span className="sr-only">{revealed ? `Hide ${label}` : `Show ${label}`}</span>
        </Button>
      )}
    </div>
  );
}

function TextFieldNotices({
  fieldKey,
  modeText,
  modeInvalid,
  showModeWarning,
  showAccountKeyWarning,
  locked,
}: Pick<
  Props,
  'fieldKey' | 'modeText' | 'modeInvalid' | 'showModeWarning' | 'showAccountKeyWarning' | 'locked'
>) {
  return (
    <>
      <ModeNotice
        fieldKey={fieldKey}
        modeText={modeText}
        modeInvalid={modeInvalid}
        showModeWarning={showModeWarning}
      />
      <AccountNotice fieldKey={fieldKey} showWarning={showAccountKeyWarning} />
      <LockNotice fieldKey={fieldKey} locked={locked} />
    </>
  );
}

function ModeNotice({
  fieldKey,
  modeText,
  modeInvalid,
  showModeWarning,
}: Pick<Props, 'fieldKey' | 'modeText' | 'modeInvalid' | 'showModeWarning'>) {
  if (fieldKey !== 'secretKey') return null;
  return (
    <>
      <p
        id="stripe-mode"
        className={`text-xs ${modeInvalid ? 'text-destructive' : 'text-muted-foreground'}`}
        aria-live="polite"
        role={modeInvalid ? 'alert' : undefined}
      >
        {modeText}
      </p>
      {showModeWarning && (
        <p className="text-xs text-muted-foreground">
          Disable Stripe before switching between test and live mode.
        </p>
      )}
    </>
  );
}

function AccountNotice({
  fieldKey,
  showWarning,
}: {
  fieldKey: ProviderFieldKey;
  showWarning: boolean;
}) {
  if (fieldKey !== 'accountId' || !showWarning) return null;
  return (
    <p className="text-xs text-muted-foreground">Changing the account requires a new secret key.</p>
  );
}

function LockNotice({ fieldKey, locked }: { fieldKey: ProviderFieldKey; locked: boolean }) {
  if (!locked) return null;
  const provider = fieldKey === 'accountId' ? 'Stripe' : 'Polar';
  const field = fieldKey === 'accountId' ? 'account' : 'organization ID';
  return (
    <p className="text-xs text-muted-foreground">{`Disable ${provider} before changing the ${field}.`}</p>
  );
}

function TextFieldHelp({ id, help, error }: Pick<Props, 'id' | 'help' | 'error'>) {
  if (error) return <FieldError id={id} error={error} />;
  return help ? (
    <p id={`${id}-help`} className="text-xs text-muted-foreground">
      {help}
    </p>
  ) : null;
}
