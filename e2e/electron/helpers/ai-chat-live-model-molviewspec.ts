import type { Page } from '@playwright/test';

export interface MolViewSpecObservation {
  structureViewId: string;
  scene: string | null;
  renderReady: boolean;
  representations: Array<{ type: string | null; color: number | null; alpha: number | null }>;
  camera: { target: number[]; position: number[] } | null;
}

export async function collectMolViewSpecObservation(
  page: Page
): Promise<MolViewSpecObservation | null> {
  return page.evaluate(async () => {
    const app = window as unknown as {
      __test: {
        getCanvasState(): {
          panels: Array<{
            activeTabId: string | null;
            tabs: Array<{ id: string; type: string; entityId: string }>;
          }>;
        };
        getStructureAttrsForTest(id: string): Promise<{ molViewSpec?: string } | null>;
        getStructureRepresentationDiagnostics(): Promise<
          Array<{
            loadedStructureKey: string | null;
            isConnected: boolean;
            isBusy: boolean;
            isLoading: boolean;
            isUpdating: boolean;
            error: string | null;
            structureCount: number;
            components: Array<{
              elementCount: number;
              representations: Array<{
                typeName: string | null;
                colorThemeParams: { value?: number };
                alpha: number | null;
              }>;
            }>;
          }>
        >;
        getActiveStructureCameraSnapshotForTest(
          key: string
        ): Promise<{ ok: boolean; snapshot?: { target: number[]; position: number[] } }>;
      };
    };
    const views = [...document.querySelectorAll<HTMLElement>('.molstar-viewer-container')].filter(
      (element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }
    );
    const tabs = app.__test
      .getCanvasState()
      .panels.flatMap((panel) =>
        panel.tabs.filter((tab) => tab.id === panel.activeTabId && tab.type === 'structure')
      );
    if (views.length !== 1 || tabs.length !== 1) return null;
    const key = views[0].dataset.structureKey;
    if (!key) return null;
    const attrs = await app.__test.getStructureAttrsForTest(tabs[0].entityId);
    const diagnostics = (await app.__test.getStructureRepresentationDiagnostics()).filter(
      (item) => item.isConnected && item.loadedStructureKey === key
    );
    const native = diagnostics.length === 1 ? diagnostics[0] : null;
    const camera = await app.__test.getActiveStructureCameraSnapshotForTest(key);
    return {
      structureViewId: tabs[0].entityId,
      scene: attrs?.molViewSpec ?? null,
      renderReady:
        !!native &&
        !native.isBusy &&
        !native.isLoading &&
        !native.isUpdating &&
        !native.error &&
        native.structureCount > 0,
      representations:
        native?.components
          .filter((component) => component.elementCount > 0)
          .flatMap((component) =>
            component.representations.map((representation) => ({
              type: representation.typeName,
              color: representation.colorThemeParams.value ?? null,
              alpha: representation.alpha,
            }))
          ) ?? [],
      camera:
        camera.ok && camera.snapshot
          ? { target: camera.snapshot.target, position: camera.snapshot.position }
          : null,
    };
  });
}
