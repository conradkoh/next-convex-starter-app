export function FieldError({ id, error }: { id: string; error: string }) {
  return (
    <p role="alert" id={`${id}-error`} className="text-xs text-destructive">
      {error}
    </p>
  );
}
