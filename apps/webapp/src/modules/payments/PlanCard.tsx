'use client';
import type { PaymentPlanKey } from '@workspace/backend/config/paymentPlans';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';

import { formatPlanPrice } from './format';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export type PlanAction =
  | { kind: 'subscribe'; onClick: () => void; pending: boolean; disabled: boolean; label: string }
  | {
      kind: 'link';
      href: string;
      label: string;
      variant: 'default' | 'outline';
      ariaLabel?: string;
    }
  | { kind: 'none'; label: string };
export interface PlanCardProps {
  planKey: PaymentPlanKey;
  name: string;
  amountCents: number;
  description: string;
  isCurrent: boolean;
  action: PlanAction;
  statusMessage: string | null;
  manageHref?: string;
  className?: string;
}

function PlanCardAction({ action, name }: { action: PlanAction; name: string }) {
  if (action.kind === 'subscribe')
    return (
      <Button
        size="lg"
        className="w-full"
        onClick={action.onClick}
        disabled={action.disabled}
        aria-label={`Subscribe to ${name}`}
      >
        {action.pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {action.pending ? 'Opening checkout…' : action.label}
      </Button>
    );
  if (action.kind === 'link')
    return (
      <Link href={action.href} className="block">
        <Button variant={action.variant} size="lg" className="w-full" aria-label={action.ariaLabel}>
          {action.label}
        </Button>
      </Link>
    );
  return (
    <p className="flex h-10 items-center text-sm font-medium text-muted-foreground">
      {action.label}
    </p>
  );
}

function PlanStatus({ message, manageHref }: { message: string | null; manageHref?: string }) {
  return (
    <div className="min-h-10">
      {message && (
        <div role="alert" className="text-xs text-destructive">
          {message}
          {manageHref && (
            <Link href={manageHref} className="ml-1 underline">
              Manage billing
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

export function PlanCard({
  name,
  amountCents,
  description,
  isCurrent,
  action,
  statusMessage,
  manageHref,
  className,
}: PlanCardProps) {
  return (
    <Card
      className={cn(
        'flex min-h-[264px] flex-col sm:min-h-[280px]',
        isCurrent && 'ring-2 ring-foreground',
        className
      )}
    >
      <CardHeader className="gap-1">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm font-bold uppercase tracking-wider">{name}</CardTitle>
          {isCurrent && <Badge variant="outline">Current plan</Badge>}
        </div>
        <div className="flex items-baseline gap-1">
          <span className="text-3xl font-bold tracking-tight tabular-nums lg:text-4xl">
            {formatPlanPrice(amountCents)}
          </span>
          <span className="text-sm text-muted-foreground">/month</span>
        </div>
        <CardDescription className="text-pretty">{description}</CardDescription>
      </CardHeader>
      <CardContent className="mt-auto flex flex-col gap-2">
        <PlanCardAction action={action} name={name} />
        <PlanStatus message={statusMessage} manageHref={manageHref} />
      </CardContent>
    </Card>
  );
}
