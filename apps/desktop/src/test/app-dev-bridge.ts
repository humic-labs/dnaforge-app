import { platform } from '../platform';
import { useCanvasStore } from '../features/canvas/store';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { useChatStore } from '../features/ai/hooks/useChat';
import { useAISettingsStore } from '../features/ai/settings';

export interface AppDevStores {
  __chatStore: typeof useChatStore;
  __canvasStore: typeof useCanvasStore;
  __workspaceStore: typeof useWorkspaceStore;
  __aiSettingsStore: typeof useAISettingsStore;
}

export type AppDevTestWindow = Window &
  Partial<AppDevStores> & {
    __attachedReadsStore?: unknown;
    __storeRefs?: Record<string, unknown>;
    __scenarios?: Record<string, unknown>;
    __test?: Record<string, unknown>;
    __perfEntries?: () => unknown[];
    __dumpWebGLSelectionDebug?: () => unknown[];
    __shellPreparedAt?: number;
    __webglMapRenderCount?: number;
  };

function getDevTestWindow(): AppDevTestWindow | null {
  return typeof window === 'undefined' ? null : (window as AppDevTestWindow);
}

let installed = false;

export function installAppDevBridge(): void {
  if (installed) return;
  const testWindow = getDevTestWindow();
  if (!testWindow) return;
  installed = true;

  testWindow.__chatStore = useChatStore;
  testWindow.__canvasStore = useCanvasStore;
  testWindow.__workspaceStore = useWorkspaceStore;
  testWindow.__aiSettingsStore = useAISettingsStore;

  void import('../features/sequence/tracks/attached-reads-store').then((mod) => {
    const liveWindow = getDevTestWindow();
    if (!liveWindow) return;
    liveWindow.__attachedReadsStore = mod.useAttachedReadsStore;
  });

  void import('../features/alignment-manager').then((mod) => {
    const liveWindow = getDevTestWindow();
    if (!liveWindow) return;
    liveWindow.__storeRefs = {
      ...(liveWindow.__storeRefs || {}),
      verificationStore: mod.useVerificationStore,
    };
  });

  void import('./scenarios/apply-dev').then((mod) => {
    const liveWindow = getDevTestWindow();
    if (!liveWindow) return;
    liveWindow.__scenarios = {
      ...(liveWindow.__scenarios || {}),
      getDevScenarioPresetById: mod.getDevScenarioPresetById,
      applyScenarioDev: mod.applyScenarioDev,
      applyDevScenarioPreset: mod.applyDevScenarioPreset,
      replayLastAppliedDevScenario: mod.replayLastAppliedDevScenario,
      getActiveDevScenarioPresetId: mod.getActiveDevScenarioPresetId,
      getLastAppliedDevScenarioPresetId: mod.getLastAppliedDevScenarioPresetId,
      cancelSequenceDrawerToolbarRetry: mod.cancelSequenceDrawerToolbarRetry,
      resetToLiveState: mod.resetToLiveState,
    };

    void import('./cold-start-reload-bridge').then(({ installColdStartReloadBridge }) => {
      const targetWindow = getDevTestWindow();
      if (!targetWindow) return;
      installColdStartReloadBridge({
        target: targetWindow,
        resetColdCaches: async () => {
          const [scene, cache] = await Promise.all([
            import('../features/sequence/components/usePrepackedAssemblyAnnotationScene'),
            import('../features/sequence/components/useAssemblyPrepackedAnnotationSceneCache'),
          ]);
          scene.resetPrepackedAssemblyAnnotationSceneTasksForTest();
          cache.resetAssemblyPrepackedAnnotationSceneCacheTasksForTest();
        },
        closeAllTabs: () => {
          const closeAllTabs = targetWindow.__test?.closeAllTabs;
          if (typeof closeAllTabs === 'function') (closeAllTabs as () => void)();
        },
        applyPreset: (presetId) => mod.applyDevScenarioPreset(presetId),
        mainIpcHeartbeat: (sessionId) => platform().genome.getDebugSnapshot(sessionId),
        getAppliedPresetId: () =>
          mod.getActiveDevScenarioPresetId() ?? mod.getLastAppliedDevScenarioPresetId(),
      });
    });
  });

  void import('./scenarios/presets').then((mod) => {
    const liveWindow = getDevTestWindow();
    if (!liveWindow) return;
    liveWindow.__scenarios = {
      ...(liveWindow.__scenarios || {}),
      sangerCleanFwdSession: mod.sangerCleanFwdSession,
      sangerCleanRcSession: mod.sangerCleanRcSession,
      sangerRcWithIndelsSession: mod.sangerRcWithIndelsSession,
      sangerHeterozygousSession: mod.sangerHeterozygousSession,
      sangerFailedSession: mod.sangerFailedSession,
      agentTraceCliSession: mod.agentTraceCliSession,

      sangerSession: mod.sangerSession,
      staleAlignmentSession: mod.staleAlignmentSession,
      realAssemblyGibsonPcrPcr: mod.realAssemblyGibsonPcrPcr,
      realAssemblyGibsonPcrPcrSpacer: mod.realAssemblyGibsonPcrPcrSpacer,
      realAssemblyGibsonPcrRdPcr: mod.realAssemblyGibsonPcrRdPcr,
      realAssemblyGibsonPcrRdPcrTwoSpacers: mod.realAssemblyGibsonPcrRdPcrTwoSpacers,
      realAssemblyNebuilderRdSpacer: mod.realAssemblyNebuilderRdSpacer,
      realAssemblyGoldenGatePcrPcr: mod.realAssemblyGoldenGatePcrPcr,
      realAssemblyGoldenGatePcrPcrSpacer: mod.realAssemblyGoldenGatePcrPcrSpacer,
      realAssemblyGoldenGatePcrRdPcr: mod.realAssemblyGoldenGatePcrRdPcr,
      realAssemblyGoldenGateRdEnzymeMismatchInvalid:
        mod.realAssemblyGoldenGateRdEnzymeMismatchInvalid,
      realAssemblyGoldenGateInternalSite: mod.realAssemblyGoldenGateInternalSite,
      ytkMocloFactoryExpressionCassette: mod.ytkMocloFactoryExpressionCassette,

      cdsExtensionIncompleteCdsScenario: mod.cdsExtensionIncompleteCdsScenario,
      cdsExtensionOriginSpanScenario: mod.cdsExtensionOriginSpanScenario,
      cdsExtensionStopJustPastOriginScenario: mod.cdsExtensionStopJustPastOriginScenario,
      cdsExtensionStopFarPastOriginScenario: mod.cdsExtensionStopFarPastOriginScenario,
    };
  });
}
