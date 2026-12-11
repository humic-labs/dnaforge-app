import type { ShellTestBridges } from '../../../apps/desktop/src/hooks/useAppTestBridges';
import type { BrowserTestMocks } from '../../../apps/desktop/src/test/mock-setup';
import type { RendererTestApi } from '../../../apps/desktop/src/test/renderer-test-bridge';
import type * as scenarios from '../../../apps/desktop/src/test/scenarios/apply-dev';

declare global {
  interface Window extends Partial<BrowserTestMocks> {
    __scenarios?: Pick<
      typeof scenarios,
      'applyDevScenarioPreset' | 'applyScenarioDev' | 'resetToLiveState'
    >;
    __e2eTestUtils?: ShellTestBridges['__e2eTestUtils'];
    __test?: Pick<
      RendererTestApi,
      | 'openSequenceTab'
      | 'getLoadedSequences'
      | 'getSequenceStore'
      | 'getCanvasStore'
      | 'getCanvasState'
      | 'openFileAndGetDocument'
    > &
      Partial<
        Pick<
          RendererTestApi,
          | 'seedNotebookPrimerArtifact'
          | 'pdfTestControl'
          | 'pdfReviewStateForTest'
          | 'resolveSequenceDocumentIdForSource'
          | 'getJunctionWorkbenchEnabled'
          | 'setJunctionWorkbenchEnabled'
          | 'getJunctionWorkbenchViewportVariant'
          | 'setJunctionWorkbenchViewportVariant'
          | 'getAssemblyState'
        > &
          Pick<
            ShellTestBridges['__test'],
            | 'reconcileWorkspaceRootForTest'
            | 'createNotebookArtifact'
            | 'mountFolderInPlace'
            | 'waitForWorkspaceReconcileIdle'
          >
      >;
    __canvasStore?: unknown;
    __chatStore?: unknown;
    __storeRefs?: {
      verificationStore?: unknown;
    };
  }
}
