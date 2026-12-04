import { Check, Copy } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface CopyValueRowProps {
  value: string;
  isCopied: boolean;
  isFailed: boolean;
  onCopy: (value: string) => void;
  copyLabel?: string;
  id?: string;
  disabled?: boolean;
}

export function CopyValueRow({
  value,
  isCopied,
  isFailed,
  onCopy,
  copyLabel = 'Copy',
  id,
  disabled,
}: CopyValueRowProps) {
  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          readOnly
          className="font-mono text-sm"
          aria-label={copyLabel}
        />
        <Button variant="outline" size="sm" onClick={() => onCopy(value)} disabled={disabled}>
          {isCopied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
          {isCopied ? 'Copied' : copyLabel}
        </Button>
      </div>
      {isFailed && (
        <p role="alert" className="text-xs text-destructive">
          Failed to copy to clipboard
        </p>
      )}
    </div>
  );
}
