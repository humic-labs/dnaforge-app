export function settleStartupInterruptedByQuit(
  startup: Promise<void>,
  isQuitting: () => boolean,
  recordInterruption: () => void
): Promise<void> {
  return startup.catch((error: unknown) => {
    if (!isQuitting()) throw error;
    recordInterruption();
  });
}
