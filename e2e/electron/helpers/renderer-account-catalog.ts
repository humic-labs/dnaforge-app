import type { AppDevTestWindow } from '../../../apps/desktop/src/test/app-dev-bridge';
import type { Page } from '@playwright/test';

export async function refreshRendererAccountCatalog(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const settings = (window as unknown as AppDevTestWindow).__aiSettingsStore;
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
