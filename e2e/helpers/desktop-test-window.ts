import type { AppDevStores } from '../../apps/desktop/src/test/app-dev-bridge';
import type { WebGLTestHooksWindow } from '../../packages/core/genome-renderer/src/react/webgl-test-hooks';
import type { snapshotWebGLState } from '../../packages/core/genome-renderer/src/webgl-registry';
import type { useLaneContractStore } from '../../apps/desktop/src/features/sequence/lane-contract-store';
import type * as scenarios from '../../apps/desktop/src/test/scenarios/apply-dev';
import type { ElectronAPI } from '../../apps/desktop/src/shared/electron-api';
import type { RendererTestApi } from '../../apps/desktop/src/test/renderer-test-bridge';
import type { createShellTestUtilities, createWorkspaceTestMethods } from '../../apps/desktop/src/hooks/app-test-methods';
import type { BrowserTestMocks } from '../../apps/desktop/src/test/mock-setup';

export interface DesktopWorkspaceViewerBridge {
  getLastViewportCenterBp: () => number | null;
  getWebglCameraCenter: () => number;
  getWebglCameraRestoreStatus: () => { phase: string; [key: string]: any };
  getWebglCameraZoom: () => number;
  getWebglCameraZoomBounds: () => { min: number; max: number; [key: string]: any };
  setWebglCameraZoom: (zoom: number, ...args: any[]) => void;
  [key: string]: any;
}

export interface DesktopTestBridge extends Pick<
  RendererTestApi,
  | 'closeAllTabs'
  | 'openFile'
  | 'openSequenceTab'
  | 'openStructureDataForTest'
  | 'getStructureInteractionState'
  | 'getActiveMolstarSelectedResiduesForTest'
  | 'getActiveStructureCameraSnapshotForTest'
  | 'getStructureSideChainVisibilityForTest'
  | 'setStructureSideChainVisibilityForTest'
  | 'clearStructureSelectionForTest'
  | 'selectStructureResidue'
  | 'createEntityReferenceForTest'
  | 'getSequenceCodonHover'
  | 'setSequenceCodonHover'
  | 'getSequenceResidueSelections'
  | 'setSequenceResidueSelections'
  | 'getSequenceSelectedCodons'
  | 'setSequenceSelectedCodons'
> {
  getLoadedSequences: () => any;
  getStructureAttrsForTest: (...args: any[]) => any;
  workspaceViewer: DesktopWorkspaceViewerBridge;
  sequenceSelection: Record<string, any>;
  residueSelectionPointerDebug?: any;
  [key: string]: any;
}

export interface DesktopSequenceViewerDiagnostics {
  scrollToBiologicalPosition: (bp: number, ...args: any[]) => void;
  viewportAnchor: () => {
    centerBp: number;
    zooming: boolean;
    [key: string]: any;
  };
  layoutGeometry: () => Record<string, any>;
  hitTargetAt: (x: number, y: number) => any;
  annotationClickTarget?: (...args: any[]) => any;
  frameState: () => Record<string, any>;
  assemblyDisplay: () => Record<string, any>;
  [key: string]: any;
}

export interface DesktopWebglState {
  zoom: number;
  viewOffset: number;
  hoveredId: string | number | null;
  selectedIds: Set<any>;
  selectedCodons?: any;
  highlightRange?: [number, number] | null;
  viewportRange?: [number, number] | null;
  themeMode?: string;
  [key: string]: any;
}

export interface DesktopCanvasContentReport {
  sequenceLength: number;
  zoomLevel: number;
  layoutVersion: number;
  [key: string]: any;
}

export interface DesktopScenariosBridge {
  applyDevScenarioPreset: (presetId: string) => Promise<void>;
  applyScenarioDev: (scenario: any) => void | Promise<void>;
  resetToLiveState: () => void;
  [key: string]: any;
}

export interface DesktopWebglRenderer {
  getCurrentPathMapper: () => any;
  getRendererDebugSnapshot: () => any;
  [key: string]: any;
}

export interface DesktopDiagBridge {
  enable: (...args: any[]) => any;
  clear: () => void;
  events: () => any[];
  [key: string]: any;
}

export interface DesktopZustandStore<TState = Record<string, any>> {
  getState: () => TState;
  setState: (...args: any[]) => void;
  subscribe: (listener: (state: TState, prevState: TState) => void) => () => void;
  [key: string]: any;
}

export type DesktopWebglStateSnapshot = () => {
  instances: Array<Record<string, any>>;
  [key: string]: any;
};

type DesktopTestWindowReservedKeys =
  | '__test'
  | '__sequenceViewerDiagnostics'
  | '__webglState'
  | '__canvasContentReport'
  | '__scenarios'
  | '__webglRenderer'
  | '__diag'
  | '__webglExposeForTests'
  | '__webglReady'
  | '__canvasStore'
  | '__chatStore'
  | '__webglStateSnapshot'
  | '__waypointTestAgentSession'
  | '__mockUtils'
  | '__testHarness'
  | '__e2eTestUtils'
  | '__storeRefs'
  | 'electronAPI';

export interface DesktopTestWindow
  extends Omit<Window, DesktopTestWindowReservedKeys>, BrowserTestMocks {
  __test: DesktopTestBridge;
  __sequenceViewerDiagnostics: DesktopSequenceViewerDiagnostics;
  __webglState: DesktopWebglState;
  __canvasContentReport: DesktopCanvasContentReport;
  __scenarios: DesktopScenariosBridge;
  __webglRenderer: DesktopWebglRenderer;
  __diag: DesktopDiagBridge;
  __webglExposeForTests?: boolean;
  __webglReady?: boolean;
  __canvasStore: DesktopZustandStore;
  __chatStore: DesktopZustandStore;
  __webglStateSnapshot: DesktopWebglStateSnapshot;
  __waypointTestAgentSession?: any;
  __e2eTestUtils: ReturnType<typeof createShellTestUtilities>;
  __storeRefs: Record<string, any>;
  electronAPI?: Record<string, any>;
  [key: `__${string}`]: any;
}

export function getDesktopTestWindow(win: Window = window): DesktopTestWindow {
  return win as unknown as DesktopTestWindow;
}

export function isScenarioPresetReady(): boolean {
  return (
    typeof (window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset ===
    'function'
  );
}

export function isScenarioPresetAndTestBridgeReady(): boolean {
  const target = window as unknown as DesktopTestWindow;
  return typeof target.__scenarios?.applyDevScenarioPreset === 'function' && Boolean(target.__test);
}

export async function applyScenarioPreset(presetId: string): Promise<void> {
  await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(presetId);
}

export type InstalledRendererControls = AppDevStores &
  Pick<BrowserTestMocks, '__testHarness'> &
  Required<
    Pick<
      WebGLTestHooksWindow,
      '__webglRenderer' | '__webglState' | '__webglSetZoom' | '__webglExposeForTests' | '__webglGenome'
    >
  > & {
    __test: RendererTestApi & ReturnType<typeof createWorkspaceTestMethods>;
    __webglStateSnapshot: typeof snapshotWebGLState;
    __laneContractStore: typeof useLaneContractStore;
    __scenarios: Pick<
      typeof scenarios,
      | 'getDevScenarioPresetById'
      | 'applyScenarioDev'
      | 'applyDevScenarioPreset'
      | 'replayLastAppliedDevScenario'
      | 'getActiveDevScenarioPresetId'
      | 'getLastAppliedDevScenarioPresetId'
      | 'cancelSequenceDrawerToolbarRetry'
      | 'resetToLiveState'
    >;
    electronAPI: ElectronAPI;
};
