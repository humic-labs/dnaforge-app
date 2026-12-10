import type { ElectronApplication } from '@playwright/test';

export interface OpenDialogCall {
  readonly title: string | null;
  readonly properties: readonly string[];
  readonly filters: ReadonlyArray<{
    readonly name: string;
    readonly extensions: readonly string[];
  }>;
  readonly returnedPaths: readonly string[];
}

export async function withElectronMainContextRetry<T>(operation: () => Promise<T>): Promise<T> {
  const maxAttempts = 50;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const contextReset =
        error instanceof Error && error.message.includes('Execution context was destroyed');
      if (!contextReset || attempt === maxAttempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('unreachable: Electron-main evaluation exhausted its retries');
}

export async function installOpenDialogQueue(
  app: ElectronApplication,
  selections: ReadonlyArray<ReadonlyArray<string>>,
  options: { delayMs?: number } = {}
): Promise<void> {
  const input = {
    queuedSelections: selections.map((selection) => [...selection]),
    delayMs: options.delayMs ?? 0,
  };
  await withElectronMainContextRetry(() =>
    app.evaluate(({ dialog }, nextInput) => {
      const scope = globalThis as typeof globalThis & {
        __referenceJourneyOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
        __referenceJourneyOpenDialogQueue?: string[][];
        __referenceJourneyOpenDialogCalls?: OpenDialogCall[];
      };
      scope.__referenceJourneyOriginalShowOpenDialog ??= dialog.showOpenDialog.bind(dialog);
      scope.__referenceJourneyOpenDialogQueue = nextInput.queuedSelections.map((paths) => [
        ...paths,
      ]);
      scope.__referenceJourneyOpenDialogCalls = [];
      dialog.showOpenDialog = (async (...args: unknown[]) => {
        const options = args.at(-1) as Electron.OpenDialogOptions;
        const returnedPaths = scope.__referenceJourneyOpenDialogQueue?.shift() ?? [];
        scope.__referenceJourneyOpenDialogCalls?.push({
          title: options.title ?? null,
          properties: [...(options.properties ?? [])],
          filters: (options.filters ?? []).map((filter) => ({
            name: filter.name,
            extensions: [...filter.extensions],
          })),
          returnedPaths: [...returnedPaths],
        });
        if (nextInput.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, nextInput.delayMs));
        }
        return {
          canceled: returnedPaths.length === 0,
          filePaths: returnedPaths,
        };
      }) as typeof dialog.showOpenDialog;
    }, input)
  );
}

export async function readOpenDialogCalls(
  app: ElectronApplication
): Promise<ReadonlyArray<OpenDialogCall>> {
  return withElectronMainContextRetry(() =>
    app.evaluate(() => {
      const scope = globalThis as typeof globalThis & {
        __referenceJourneyOpenDialogCalls?: OpenDialogCall[];
      };
      return scope.__referenceJourneyOpenDialogCalls ?? [];
    })
  );
}

export async function restoreOpenDialog(app: ElectronApplication): Promise<void> {
  await withElectronMainContextRetry(() =>
    app.evaluate(({ dialog }) => {
      const scope = globalThis as typeof globalThis & {
        __referenceJourneyOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
        __referenceJourneyOpenDialogQueue?: unknown;
        __referenceJourneyOpenDialogCalls?: unknown;
      };
      if (scope.__referenceJourneyOriginalShowOpenDialog) {
        dialog.showOpenDialog = scope.__referenceJourneyOriginalShowOpenDialog;
        delete scope.__referenceJourneyOriginalShowOpenDialog;
      }
      delete scope.__referenceJourneyOpenDialogQueue;
      delete scope.__referenceJourneyOpenDialogCalls;
    })
  );
}

export interface SaveDialogCall {
  readonly defaultPath: string | null;
  readonly filters: ReadonlyArray<{
    readonly name: string;
    readonly extensions: readonly string[];
  }>;
  readonly returnedPath: string | null;
}

export async function installSaveDialogQueue(
  app: ElectronApplication,
  paths: ReadonlyArray<string | null>
): Promise<void> {
  await withElectronMainContextRetry(() =>
    app.evaluate(
      ({ dialog }, queued) => {
        const scope = globalThis as typeof globalThis & {
          __referenceJourneyOriginalShowSaveDialog?: typeof dialog.showSaveDialog;
          __referenceJourneySaveDialogQueue?: Array<string | null>;
          __referenceJourneySaveDialogCalls?: SaveDialogCall[];
        };
        scope.__referenceJourneyOriginalShowSaveDialog ??= dialog.showSaveDialog.bind(dialog);
        scope.__referenceJourneySaveDialogQueue = [...queued];
        scope.__referenceJourneySaveDialogCalls = [];
        dialog.showSaveDialog = (async (...args: unknown[]) => {
          const options = args.at(-1) as Electron.SaveDialogOptions;
          const returnedPath = scope.__referenceJourneySaveDialogQueue?.shift();
          if (returnedPath === undefined) {
            throw new Error(`No deterministic save-dialog result for ${options.defaultPath}`);
          }
          scope.__referenceJourneySaveDialogCalls?.push({
            defaultPath: options.defaultPath ?? null,
            filters: (options.filters ?? []).map((filter) => ({
              name: filter.name,
              extensions: [...filter.extensions],
            })),
            returnedPath,
          });
          return { canceled: returnedPath === null, filePath: returnedPath ?? undefined };
        }) as typeof dialog.showSaveDialog;
      },
      [...paths]
    )
  );
}

export async function readSaveDialogCalls(
  app: ElectronApplication
): Promise<ReadonlyArray<SaveDialogCall>> {
  return withElectronMainContextRetry(() =>
    app.evaluate(() => {
      const scope = globalThis as typeof globalThis & {
        __referenceJourneySaveDialogCalls?: SaveDialogCall[];
      };
      return scope.__referenceJourneySaveDialogCalls ?? [];
    })
  );
}

export async function restoreSaveDialog(app: ElectronApplication): Promise<void> {
  await withElectronMainContextRetry(() =>
    app.evaluate(({ dialog }) => {
      const scope = globalThis as typeof globalThis & {
        __referenceJourneyOriginalShowSaveDialog?: typeof dialog.showSaveDialog;
        __referenceJourneySaveDialogQueue?: unknown;
        __referenceJourneySaveDialogCalls?: unknown;
      };
      if (scope.__referenceJourneyOriginalShowSaveDialog) {
        dialog.showSaveDialog = scope.__referenceJourneyOriginalShowSaveDialog;
        delete scope.__referenceJourneyOriginalShowSaveDialog;
      }
      delete scope.__referenceJourneySaveDialogQueue;
      delete scope.__referenceJourneySaveDialogCalls;
    })
  );
}
