import type { Page } from '@playwright/test';

export async function refreshRendererAccountCatalog(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const settings = (
      window as typeof window & {
        __aiSettingsStore?: {
          getState(): {
            refreshAgentDetection(): Promise<{
              codex?: {
                models?: readonly { id: string }[];
                modelCatalog?: { status: string; observedModelCount: number };
              };
            } | null>;
          };
        };
      }
    ).__aiSettingsStore;
    const detection = await settings?.getState().refreshAgentDetection();
    const codex = detection?.codex;
    if (
      codex?.modelCatalog?.status !== 'complete' ||
      codex.modelCatalog.observedModelCount < 1 ||
      codex.modelCatalog.observedModelCount !== codex.models?.length
    ) {
      throw new Error('Current renderer account models are not ready');
    }
  });
}
