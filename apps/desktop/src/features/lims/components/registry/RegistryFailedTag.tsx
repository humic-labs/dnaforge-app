export function RegistryFailedTag({ testId = 'lims-registry-failed' }: { testId?: string }) {
  return (
    <span
      data-testid={testId}
      className="inline-flex flex-shrink-0 items-center gap-1 rounded bg-error/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-error"
    >
      <span aria-hidden="true">!</span>
      Failed
    </span>
  );
}
