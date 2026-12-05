'use client';

import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Save, TestTube } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import { CopyValueRow } from '@/components/CopyValueRow';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ProviderFormModel } from '@/modules/payments/providerFormModel';

type Result = {
  variant: 'default' | 'destructive';
  title: string;
  message: string;
  issues?: string[];
  conflict?: boolean;
} | null;
type Props = {
  model: ProviderFormModel;
  result: Result;
  pending: boolean;
  configured: boolean;
  webhookUrl: string | null;
  copiedKey: string | null;
  failedKey: string | null;
  nonPlanFields: ReactNode[];
  planFields: ReactNode[];
  resetRef: RefObject<HTMLButtonElement | null>;
  onSave: () => void;
  onTest: () => void;
  onResetClick: () => void;
  onReload: () => void;
  onCopy: (value: string) => void;
};

function ConfigurationResult({ result, onReload }: Pick<Props, 'result' | 'onReload'>) {
  if (!result) return null;
  return (
    <Alert variant={result.variant}>
      <>
        {result.variant === 'destructive' ? <AlertCircle /> : <CheckCircle2 />}
        <AlertTitle>{result.title}</AlertTitle>
        <AlertDescription>
          <p>{result.message}</p>
          {!!result.issues?.length && (
            <ul className="mt-2 list-disc space-y-1 pl-4">
              {result.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {result.conflict && (
            <Button variant="outline" size="sm" onClick={onReload}>
              Reload saved values
            </Button>
          )}
        </AlertDescription>
      </>
    </Alert>
  );
}

function WebhookSection(
  props: Pick<Props, 'model' | 'webhookUrl' | 'copiedKey' | 'failedKey' | 'onCopy'>
) {
  const { model, webhookUrl, copiedKey, failedKey, onCopy } = props;
  return (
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
          onCopy={onCopy}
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
  );
}

function ConfigurationActions({
  model,
  pending,
  configured,
  resetRef,
  onSave,
  onTest,
  onResetClick,
}: Pick<
  Props,
  'model' | 'pending' | 'configured' | 'resetRef' | 'onSave' | 'onTest' | 'onResetClick'
>) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row xl:flex-col">
      <Button onClick={onSave} disabled={pending} className="w-full sm:w-auto xl:w-full">
        {pending ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <Save className="mr-2 h-4 w-4" />
        )}
        {pending ? 'Saving…' : `Save ${model.label} configuration`}
      </Button>
      <Button
        variant="outline"
        onClick={onTest}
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
      {configured && (
        <Button
          ref={resetRef}
          variant="destructive"
          onClick={onResetClick}
          disabled={pending}
          className="w-full sm:w-auto xl:w-full"
        >
          <RotateCcw className="mr-2 h-4 w-4" />
          Reset {model.label} configuration
        </Button>
      )}
    </div>
  );
}

export function ProviderConfigurationCard(props: Props) {
  const {
    model,
    result,
    pending,
    configured,
    webhookUrl,
    copiedKey,
    failedKey,
    nonPlanFields,
    planFields,
    resetRef,
    onSave,
    onTest,
    onResetClick,
    onReload,
    onCopy,
  } = props;
  const stripe = model.provider === 'stripe';
  return (
    <Card>
      <CardHeader>
        <CardTitle>{model.label} configuration</CardTitle>
        <CardDescription>
          {stripe ? 'Credentials and price mapping' : 'Credentials and product mapping'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <ConfigurationResult result={result} onReload={onReload} />
        {nonPlanFields}
        <div className="space-y-3">
          <p className="text-sm font-medium">{model.planGroupLabel}</p>
          <div className="grid gap-4 sm:grid-cols-3">{planFields}</div>
        </div>
        <WebhookSection
          model={model}
          webhookUrl={webhookUrl}
          copiedKey={copiedKey}
          failedKey={failedKey}
          onCopy={onCopy}
        />
        <ConfigurationActions
          {...{ model, pending, configured, resetRef, onSave, onTest, onResetClick }}
        />
      </CardContent>
    </Card>
  );
}
