import type { AppScenario } from '../../../apps/desktop/src/test/scenarios/types';
import type {
  AssemblyState,
  ValidationError,
} from '../../../apps/desktop/src/features/design/types';

declare global {
  interface Window {
    __scenarios?: {
      applyDevScenarioPreset: typeof import('../../../apps/desktop/src/test/scenarios/apply-dev').applyDevScenarioPreset;
      applyScenarioDev: (scenario: AppScenario) => void | Promise<void>;
      resetToLiveState: () => void;
    };
    __mockUtils?: {
      setMockFileContent: (path: string, content: string | Uint8Array) => void;
      getMockFileContent: (path: string) => string | null;
      setMockGitStatusPorcelain: (porcelain: string) => void;
      setFileTree: (
        dir: string,
        entries: Array<{ name: string; isDirectory: boolean; content?: string }>
      ) => void;
      clearFileTree: () => void;
      seedEntityReference: (params: {
        id: string;
        entity_type: string;
        display_label: string;
        locator: string;
        deep_link_params?: string | null;
        data?: string | null;
      }) => Promise<void>;
      getEntityReferences: () => Promise<
        Array<{ id: string; locator: string; [key: string]: unknown }>
      >;
      seedLegacyReferenceConversation: (input: {
        conversationId: string;
        title: string;
        workspacePath: string;
        messageId: string;
        referenceId: string;
        displayLabel: string;
        locator: string;
        workspaceScope: string | null;
      }) => Promise<void>;
    };
    __testHarness?: {
      getSequence: (documentId: string) => unknown;
      getSequenceVersion: (documentId: string) => number;
      isDirty: (documentId: string) => boolean;
      getFileContent: (path: string) => string | null;
      getOpenSequenceDocumentIds: () => string[];
    };
    __e2eTestUtils?: {
      openFile: (path: string) => void;
      setWorkspace: (path: string) => void;
      getFixturesPath: () => string;
    };
    __test?: {
      openSequenceTab(
        path: string
      ): ReturnType<
        typeof import('../../../apps/desktop/src/features/document-opening/compat').openSequenceFile
      >;
      getLoadedSequences(): { activeDocumentId: string | null };
      reconcileWorkspaceRootForTest?: (
        root: string
      ) => ReturnType<
        typeof import('../../../apps/desktop/src/services/mounted-workspace-reconcile').reconcileMountedWorkspaceRoot
      >;
      createNotebookArtifact?: (
        context: import('../../../apps/desktop/src/components/FileBrowser').WorkspaceCreationContext
      ) => void;
      getSequenceStore: () => ReturnType<
        typeof import('../../../apps/desktop/src/features/sequence/store').useSequenceStore.getState
      >;
      getCanvasStore: () => ReturnType<
        typeof import('../../../apps/desktop/src/features/canvas/store').useCanvasStore.getState
      >;
      getCanvasState: () => {
        focusedPanelId: string | null;
        panels: Array<{
          id: string;
          activeTabId: string | null;
          tabs: Array<
            Pick<
              ReturnType<
                typeof import('../../../apps/desktop/src/features/canvas/store').useCanvasStore.getState
              >['panels'][string]['tabs'][number],
              'id' | 'type' | 'entityId' | 'label'
            > & { isDirty: boolean }
          >;
        }>;
      };
      seedNotebookPrimerArtifact?: (input: {
        artifactId?: string;
        workspaceRoot: string;
        name: string;
        sequence: string;
      }) => Promise<{ primerId: string; registryEntityId: string; relativePath: string }>;
      pdfTestControl?: (
        action: 'hold' | 'release' | 'fail' | 'entered' | 'reset',
        phase?: import('../../../apps/desktop/src/features/pdf/pdf-test-controls').PdfTestPhase
      ) => Promise<number>;
      pdfReviewStateForTest?: (
        registration?: import('../../../apps/desktop/src/features/paper-protocol-review/store').ProtocolReviewRegistration
      ) => Promise<
        ReturnType<
          typeof import('../../../apps/desktop/src/features/paper-protocol-review/store').usePaperProtocolReviewStore.getState
        >['pdfs']
      >;
      openFileAndGetDocument: (
        path: string
      ) => Promise<{ tabId: string; documentId: string } | null>;
      resolveSequenceDocumentIdForSource?: (path: string) => Promise<string | null>;
      mountFolderInPlace?: (path: string) => Promise<unknown>;
      waitForWorkspaceReconcileIdle?: typeof import('../../../apps/desktop/src/services/workspace-reconcile-lifecycle').waitForWorkspaceReconcileIdle;
      getJunctionWorkbenchEnabled?: () => boolean;
      setJunctionWorkbenchEnabled?: (enabled: boolean) => void;
      getJunctionWorkbenchViewportVariant?: () =>
        | 'legacy-linked-camera'
        | 'registered-assembly-viewport';
      setJunctionWorkbenchViewportVariant?: (
        variant: 'legacy-linked-camera' | 'registered-assembly-viewport'
      ) => void;
      getAssemblyState?: (designId: string) => {
        state: AssemblyState | null;
        validationErrors: ValidationError[];
        pendingDispatchId: string | null;
        version: number | null;
      };
    };
    __canvasStore?: unknown;
    __chatStore?: unknown;
    __storeRefs?: {
      verificationStore?: unknown;
    };
  }
}
