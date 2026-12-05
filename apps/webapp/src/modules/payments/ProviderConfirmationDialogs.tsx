'use client';

import type { RefObject } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

type Props = {
  label: string;
  disableBody: string;
  resetBody: string;
  disableOpen: boolean;
  resetOpen: boolean;
  disableError: string | null;
  resetError: string | null;
  togglePending: boolean;
  pending: boolean;
  switchRef: RefObject<HTMLButtonElement | null>;
  resetRef: RefObject<HTMLButtonElement | null>;
  onDisableOpenChange: (open: boolean) => void;
  onResetOpenChange: (open: boolean) => void;
  onDisable: () => void;
  onReset: () => void;
};

export function ProviderConfirmationDialogs(props: Props) {
  const {
    label,
    disableBody,
    resetBody,
    disableOpen,
    resetOpen,
    disableError,
    resetError,
    togglePending,
    pending,
    switchRef,
    resetRef,
    onDisableOpenChange,
    onResetOpenChange,
    onDisable,
    onReset,
  } = props;
  return (
    <>
      <AlertDialog open={disableOpen} onOpenChange={onDisableOpenChange}>
        <AlertDialogContent finalFocus={switchRef} className="max-w-xs sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Disable {label} payments?</AlertDialogTitle>
            <AlertDialogDescription>{disableBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {disableError && (
            <p role="alert" className="text-sm text-destructive">
              {disableError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={togglePending} autoFocus>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={togglePending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                onDisable();
              }}
            >
              {togglePending ? 'Disabling…' : `Disable ${label}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={resetOpen} onOpenChange={onResetOpenChange}>
        <AlertDialogContent finalFocus={resetRef} className="max-w-xs sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Reset {label} configuration?</AlertDialogTitle>
            <AlertDialogDescription>{resetBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {resetError && (
            <p role="alert" className="text-sm text-destructive">
              {resetError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} autoFocus>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                onReset();
              }}
            >
              {pending ? 'Resetting…' : `Reset ${label} configuration`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
