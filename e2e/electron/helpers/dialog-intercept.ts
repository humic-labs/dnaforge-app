import type { ElectronApplication } from '@playwright/test';

export async function interceptDialog(
  electronApp: ElectronApplication,
  responseIndex: number,
  responseDelayMs = 0
): Promise<void> {
  await electronApp.evaluate(
    async ({ dialog }, { idx, delayMs }) => {
      const origShowMessageBox = dialog.showMessageBox;
      const origShowErrorBox = dialog.showErrorBox;
      const g = globalThis as unknown as Record<string, unknown>;
      g.__origShowMessageBox = origShowMessageBox;
      g.__origShowErrorBox = origShowErrorBox;
      g.__lastDialogOpts = null;
      g.__dialogCallCount = 0;
      g.__dialogResponseCount = 0;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = (args.length >= 2 ? args[1] : args[0]) as unknown;
        g.__lastDialogOpts = opts;
        g.__dialogCallCount = ((g.__dialogCallCount as number) || 0) + 1;
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        g.__dialogResponseCount = ((g.__dialogResponseCount as number) || 0) + 1;
        return { response: idx, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      dialog.showErrorBox = ((title: string, content: string) => {
        g.__lastDialogOpts = { type: 'error', title, message: title, detail: content };
        g.__dialogCallCount = ((g.__dialogCallCount as number) || 0) + 1;
      }) as typeof dialog.showErrorBox;
    },
    { idx: responseIndex, delayMs: responseDelayMs }
  );
}

export async function restoreDialog(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(async ({ dialog }) => {
    const g = globalThis as unknown as Record<string, unknown>;
    if (g.__origShowMessageBox) {
      dialog.showMessageBox = g.__origShowMessageBox as typeof dialog.showMessageBox;
      delete g.__origShowMessageBox;
    }
    if (g.__origShowErrorBox) {
      dialog.showErrorBox = g.__origShowErrorBox as typeof dialog.showErrorBox;
      delete g.__origShowErrorBox;
    }
  });
}

export async function getLastDialogOpts(
  electronApp: ElectronApplication
): Promise<Record<string, unknown> | null> {
  return electronApp.evaluate(async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    return (g.__lastDialogOpts as Record<string, unknown>) ?? null;
  });
}

export async function getDialogCallCount(electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    return (g.__dialogCallCount as number) ?? 0;
  });
}

export async function getDialogResponseCount(electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    return (g.__dialogResponseCount as number) ?? 0;
  });
}
