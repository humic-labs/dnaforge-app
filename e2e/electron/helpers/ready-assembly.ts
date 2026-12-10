import type { Page } from '@playwright/test';
import type { useCanvasStore } from '../../../apps/desktop/src/features/canvas/store';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

declare global {
  interface Window {
    __canvasStore: typeof useCanvasStore;
  }
}

export async function injectReadyAssembly(
  page: Page,
  factoryName: string,
  workspaceRoot: string
): Promise<{ id: string; name: string; panelId: string }> {
  const info = await page.evaluate(
    async ({ fname, root }) => {
      const scenarios = (window as { __scenarios?: Record<string, unknown> }).__scenarios;
      const factory = scenarios?.[fname] as undefined | (() => any);
      const testBridge = (window as unknown as DesktopTestWindow).__test;
      const canvasStore = (window as unknown as DesktopTestWindow).__canvasStore;
      if (typeof factory !== 'function' || !testBridge || !canvasStore) {
        return { error: `required bridges/factory missing for ${fname}` };
      }
      const scenario = factory();
      const template = Object.values(scenario.designs.designs)[0] as {
        id: string;
        name: string;
        assemblyMethod: unknown;
      };
      const designStore = testBridge.getDesignStore();
      const draftId = designStore.createDraftDesign(template.name, template.assemblyMethod);
      const design = {
        ...template,
        id: draftId,
        constructId: testBridge.getDesignStore().designs[draftId].constructId,
      };
      for (const [documentId, sequence] of Object.entries(scenario.sequences ?? {})) {
        testBridge.getSequenceStore().setSequence(documentId, sequence);
      }
      designStore.upsertDesignFromArtifact(design);
      designStore.setActiveDesign?.(design.id);
      const created = await testBridge.createDesignArtifactForTest({
        workspaceRoot: root,
        design,
        fileName: `${fname}-${draftId}.wpdesign.json`,
      });
      if (
        !created?.artifact?.path ||
        created.binding?.path !== created.artifact.path ||
        created.binding?.status !== 'current'
      ) {
        return { error: 'ready assembly did not get its durable native draft binding' };
      }
      canvasStore.getState().openWithSmartPlacement('design', design.id, design.name);
      const found = canvasStore.getState().findTab('design', design.id);
      return { id: design.id, name: design.name, panelId: found?.panelId as string };
    },
    { fname: factoryName, root: workspaceRoot }
  );
  if ('error' in info) throw new Error((info as { error: string }).error);
  return info as { id: string; name: string; panelId: string };
}
