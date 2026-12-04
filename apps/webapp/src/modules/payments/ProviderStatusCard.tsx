'use client';

import type { ReactNode, RefObject } from 'react';

import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';

type Props = {
  provider: string;
  label: string;
  stripe: boolean;
  enabled: boolean;
  complete: boolean;
  dirty: boolean;
  pending: boolean;
  togglePending: boolean;
  switchHelper: string;
  toggleError: string | null;
  switchRef: RefObject<HTMLButtonElement | null>;
  statusRows: ReactNode;
  onToggle: (checked: boolean) => void;
};

export function ProviderStatusCard(props: Props) {
  const {
    provider,
    label,
    stripe,
    enabled,
    complete,
    dirty,
    pending,
    togglePending,
    switchHelper,
    toggleError,
    switchRef,
    statusRows,
    onToggle,
  } = props;
  return (
    <Card className={stripe ? 'min-h-[340px] max-h-[420px]' : 'min-h-[320px] max-h-[400px]'}>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor={`${provider}-payments-switch`} className="text-base font-medium">
              {label} payments
            </Label>
            <p id={`${provider}-enabled-help`} className="text-sm text-muted-foreground">
              {switchHelper}
            </p>
          </div>
          <Switch
            ref={switchRef}
            id={`${provider}-payments-switch`}
            checked={enabled}
            onCheckedChange={onToggle}
            disabled={!complete || dirty || pending || togglePending}
            aria-label={`${label} payments`}
            aria-describedby={`${provider}-enabled-help`}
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
  );
}
