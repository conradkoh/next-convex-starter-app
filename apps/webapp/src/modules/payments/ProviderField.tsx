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

export function ProviderField(props: Props) {
  return props.fieldKey === 'environment' ? (
    <EnvironmentProviderField {...props} />
  ) : (
    <TextProviderField {...props} />
  );
}

function EnvironmentProviderField({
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

function TextProviderField({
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
  return (
    <div className="space-y-2">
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
          ref={inputRef}
          id={id}
          type={secret ? (revealed ? 'text' : 'password') : 'text'}
          value={secret && saved && !focused && !value ? '•'.repeat(32) : value}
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
          onChange={(event) => onUpdate(key, event.target.value)}
          onFocus={() => onFocus(key)}
          onBlur={() => onBlur(key)}
          aria-invalid={error || (key === 'secretKey' && modeInvalid) ? true : undefined}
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
            onClick={() => onReveal(key)}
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
      {key === 'secretKey' && (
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
      )}
      {key === 'accountId' && showAccountKeyWarning && (
        <p className="text-xs text-muted-foreground">
          Changing the account requires a new secret key.
        </p>
      )}
      {locked && (
        <p className="text-xs text-muted-foreground">{`Disable ${key === 'accountId' ? 'Stripe' : 'Polar'} before changing the ${key === 'accountId' ? 'account' : 'organization ID'}.`}</p>
      )}
      {error ? (
        <FieldError id={id} error={error} />
      ) : (
        help && (
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {help}
          </p>
        )
      )}
    </div>
  );
}
