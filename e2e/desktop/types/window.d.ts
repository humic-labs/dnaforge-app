import type { SelectionState } from '../../../apps/desktop/src/features/sequence/selection-state';
import type {
  createShellTestUtilities,
  createWorkspaceTestMethods,
} from '../../../apps/desktop/src/hooks/app-test-methods';
import type { BrowserTestMocks } from '../../../apps/desktop/src/test/mock-setup';
import type { RendererTestApi } from '../../../apps/desktop/src/test/renderer-test-bridge';
import type * as scenarios from '../../../apps/desktop/src/test/scenarios/apply-dev';

declare global {
  interface Window extends Partial<BrowserTestMocks> {
    __scenarios?: Pick<
      typeof scenarios,
      'applyDevScenarioPreset' | 'applyScenarioDev' | 'resetToLiveState'
    >;
    __e2eTestUtils?: ReturnType<typeof createShellTestUtilities>;
    __test?: RendererTestApi &
      Partial<
        Pick<
          ReturnType<typeof createWorkspaceTestMethods>,
          | 'reconcileWorkspaceRootForTest'
          | 'createNotebookArtifact'
          | 'mountFolderInPlace'
          | 'waitForWorkspaceReconcileIdle'
        >
      > & {
        workspaceSelection?: Record<string, { selection: SelectionState }>;
      };
    __canvasStore?: unknown;
    __chatStore?: unknown;
    __storeRefs?: {
      verificationStore?: unknown;
    };
  }
}
