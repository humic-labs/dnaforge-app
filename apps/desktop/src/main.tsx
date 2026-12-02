import { initDevConsole } from './shared/utils/devConsoleInit';
initDevConsole();
import { installNativeWheelMetadataSource } from '@waypoint/platform/wheel-motion';
import { installPresentationInput } from './presentation/browser-input';
const disposePresentationInput = installPresentationInput(document);
import.meta.hot?.dispose(disposePresentationInput);
const sequenceWheel = window.electronAPI?.sequenceWheel;
if (sequenceWheel?.nativeWheelMetadata) {
  const dispose = installNativeWheelMetadataSource(document, (handler) =>
    sequenceWheel.onWheelMetadata(handler)
  );
  import.meta.hot?.dispose(dispose);
}

document.documentElement.dataset.dnaforgeMacTeamIdCutoverBuild =
  __DNAFORGE_MAC_TEAM_ID_CUTOVER_RENDERER_MARKER__;
document.documentElement.dataset.dnaforgeHostedAiBuild = __DNAFORGE_HOSTED_AI_RENDERER_MARKER__;

const __searchParams__ = new URLSearchParams(window.location.search);
const __harnessMode__ = __searchParams__.has('harness');
const __importPickerDesignMode__ =
  import.meta.env.DEV && __searchParams__.get('design') === 'import-picker';
const __e2eMode__ = __searchParams__.get('e2e') === 'true';

import { initSentryRenderer } from './lib/sentry';
if (!__harnessMode__ && !__importPickerDesignMode__ && !__e2eMode__) {
  void initSentryRenderer();
}

import { installRendererErrorReporter } from './lib/renderer-error-reporter';
if (import.meta.env.PROD && !__harnessMode__ && !__importPickerDesignMode__ && !__e2eMode__) {
  installRendererErrorReporter();
}

import { installBreadcrumbCapture } from './lib/renderer-breadcrumbs';
if (import.meta.env.PROD && !__harnessMode__ && !__importPickerDesignMode__ && !__e2eMode__) {
  installBreadcrumbCapture();
}

import React from 'react';
import ReactDOM from 'react-dom/client';
import { initPlatform, platform } from './platform';
import App from './App';
import { StartupSurface, type StartupStage } from './startup/StartupSurface';
import { prepareSequenceFonts } from './startup/sequence-fonts';
import { ErrorBoundary } from './shared/components/ErrorBoundary';
import { isBrowserOnly } from './utils/environment';
import {
  MacTeamIdCutoverBlocker,
  shouldShowMacTeamIdCutoverBlocker,
} from './components/MacTeamIdCutoverBlocker';
import { Providers } from './shared/context';
import { CommandScopeProvider } from './commands';
import './index.css';

let rendererAgentBridgeDisposer: (() => void) | null = null;
const startupDisposers: Array<() => void> = [];
function disposeRendererStartup(): void {
  for (const dispose of startupDisposers.splice(0).reverse()) dispose();
}
window.addEventListener('pagehide', disposeRendererStartup, { once: true });
if (import.meta.hot) import.meta.hot.dispose(disposeRendererStartup);

async function rebindRendererAgentBridge(): Promise<void> {
  const { installRendererAgentBridge } =
    await import('./features/agent-bridge/install-renderer-agent-bridge');
  rendererAgentBridgeDisposer?.();
  rendererAgentBridgeDisposer = installRendererAgentBridge();
}

type RendererBootWindow = Window & {
  __WAYPOINT_RENDERER_BOOTED_AT__?: number;
  __WAYPOINT_RENDERER_BUILD__?: {
    appVersion: string;
    mode: string;
    sourceFingerprint: string;
    sourceCommit: string | null;
  };
  __webglExposeForTests?: boolean;
  __test?: Record<string, unknown>;
};

let testBridgeReady: Promise<void> = Promise.resolve();

if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
  const bootWindow = window as RendererBootWindow;
  bootWindow.__WAYPOINT_RENDERER_BOOTED_AT__ = Date.now();
  bootWindow.__WAYPOINT_RENDERER_BUILD__ = {
    appVersion: __APP_VERSION__,
    mode: import.meta.env.MODE,
    sourceFingerprint: __WAYPOINT_BUILD_SOURCE_FINGERPRINT__,
    sourceCommit: __DNAFORGE_APP_BUILD__?.sourceCommit ?? null,
  };
  bootWindow.__webglExposeForTests = true;
  bootWindow.__test ??= {};
  testBridgeReady = import('./test/renderer-test-bridge')
    .then(({ installRendererTestBridge }) => {
      installRendererTestBridge({
        addDisposer: (dispose) => {
          startupDisposers.push(dispose);
        },
        rebindRendererAgentBridge,
      });
    })
    .catch((error: unknown) => {
      console.error('[TestBridge] Failed to initialize renderer test bridge:', error);
    });
}

const __harnessParam__ = new URLSearchParams(window.location.search).get('harness');
const isHarness = __harnessParam__ !== null;
const isMultiLaneHarness = __harnessParam__ === 'multilane';

function showHarnessStartupError(error: unknown): void {
  console.error('[Startup] fonts failed:', error);
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <StartupSurface stage="fonts" error={error} />
  );
}

if (new URLSearchParams(window.location.search).has('proteinExperimentWorker')) {
  void import('./features/ai/molecular-experiment-worker')
    .then(({ bootMolecularExperimentWorker }) => bootMolecularExperimentWorker())
    .catch((error) => console.error('[Protein experiment] Worker startup failed:', error));
} else if (__importPickerDesignMode__) {
  import('./design-lab/import-picker/ImportPickerComparisonPage').then(
    ({ ImportPickerComparisonPage }) => {
      ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
        <React.StrictMode>
          <ImportPickerComparisonPage />
        </React.StrictMode>
      );
    }
  );
} else if (isMultiLaneHarness) {
  Promise.all([prepareSequenceFonts(), import('./harness/MultiLaneHarnessPage')])
    .then(([, { MultiLaneHarnessPage }]) => {
      ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
        <React.StrictMode>
          <MultiLaneHarnessPage />
        </React.StrictMode>
      );
    })
    .catch(showHarnessStartupError);
} else if (__searchParams__.has('terminal-window') && 'electronAPI' in window) {
  Promise.all([
    initPlatform(),
    prepareSequenceFonts(),
    import('./features/terminal/TerminalWindow'),
  ])
    .then(([, , { TerminalWindow }]) => {
      ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
        <React.StrictMode>
          <TerminalWindow groupId={__searchParams__.get('terminal-window')!} />
        </React.StrictMode>
      );
    })
    .catch(showHarnessStartupError);
} else if (isHarness) {
  Promise.all([prepareSequenceFonts(), import('./harness/HarnessPage')])
    .then(([, { HarnessPage }]) => {
      ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
        <React.StrictMode>
          <HarnessPage />
        </React.StrictMode>
      );
    })
    .catch(showHarnessStartupError);
} else {
  const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
  const macTeamIdCutoverEnabled = __DNAFORGE_MAC_TEAM_ID_CUTOVER__;
  const macTeamIdCutoverBlocked = shouldShowMacTeamIdCutoverBlocker({
    cutoverEnabled: macTeamIdCutoverEnabled,
    navigatorPlatform: window.navigator.platform,
  });

  if (macTeamIdCutoverBlocked) {
    root.render(
      <React.StrictMode>
        <MacTeamIdCutoverBlocker />
      </React.StrictMode>
    );
  } else {
    let stage: StartupStage = 'fonts';
    root.render(<StartupSurface stage={stage} />);
    void (async () => {
      await prepareSequenceFonts();
      stage = 'platform';
      root.render(<StartupSurface stage={stage} />);
      await initPlatform();
      void import('./features/canvas/store')
        .then(({ runCanvasOversizeScan }) => runCanvasOversizeScan())
        .catch((error: unknown) =>
          console.warn('[Startup] Canvas oversize scan failed:', error)
        );
      const { loadId } = await platform().startup.getState();
      stage = 'listeners';
      root.render(<StartupSurface stage={stage} />);
      if (isBrowserOnly() && import.meta.env.DEV) {
        const { initializeTestSchema } = await import('./test/initializeTestSchema');
        await initializeTestSchema();
      }
      const { observeEntityViews } = await import('./services/observe-entity-views');
      const { initDirtyReporter, initSaveAllHandler, saveAllUnsavedWork } =
        await import('./shared/dirty-reporter');
      const { startUnsavedSequenceRecovery } =
        await import('./features/sequence/unsaved-sequence-recovery');
      const { offerUnsavedNewDrafts } = await import('./shared/unsaved-draft-recovery');
      const { installLegacyUnsavedDiscard } = await import('./services/legacy-unsaved-discard');
      const { installBlankWindowFallback } = await import('./startup/blank-window-fallback');
      const { installRendererAgentBridge } =
        await import('./features/agent-bridge/install-renderer-agent-bridge');
      const { installMigrationRenderValidationProbe } =
        await import('./features/benchling-migration/install-render-validation');
      const { startDesignArtifactMirroring } =
        await import('./features/design/design-artifact-mirror');
      const { handleWorkspaceRendererMutationWithStores } =
        await import('./services/workspace-renderer-mutation');
      const { installNativeDocumentWorkspacePublisher, deferNativeDocumentWorkspaceStartup } =
        await import('./services/native-document-workspaces');
      const releaseNativeDocumentStartup = isBrowserOnly()
        ? () => {}
        : deferNativeDocumentWorkspaceStartup();
      startupDisposers.push(releaseNativeDocumentStartup);
      let nativeWorkspacesPublished = false;
      let newDraftsOffered = false;
      const { installReferenceVersionUsageTracking } =
        await import('./features/sequence/reference-version-usage');
      startupDisposers.push(observeEntityViews());
      startupDisposers.push(installReferenceVersionUsageTracking());
      startupDisposers.push(initDirtyReporter());
      startupDisposers.push(initSaveAllHandler());
      startupDisposers.push(startUnsavedSequenceRecovery());
      startupDisposers.push(installLegacyUnsavedDiscard());
      startupDisposers.push(
        installBlankWindowFallback(document.getElementById('root') as HTMLElement, {
          saveAll: saveAllUnsavedWork,
        })
      );
      rendererAgentBridgeDisposer = installRendererAgentBridge();
      startupDisposers.push(() => {
        rendererAgentBridgeDisposer?.();
        rendererAgentBridgeDisposer = null;
      });
      startupDisposers.push(installMigrationRenderValidationProbe());
      startupDisposers.push(startDesignArtifactMirroring());
      startupDisposers.push(
        platform().workspaceMutations.onLifecycle(handleWorkspaceRendererMutationWithStores)
      );
      stage = 'shell';
      const { useAISettingsStore } = await import('./features/ai/settings');
      void useAISettingsStore.getState().initialize();
      await testBridgeReady;
      root.render(
        <React.StrictMode>
          <ErrorBoundary
            fallback={
              <StartupSurface
                stage="shell"
                error="A display error stopped the workspace from rendering."
              />
            }
          >
            <Providers>
              <CommandScopeProvider>
                <App
                  onShellReady={async () => {
                    const accepted = await platform().startup.acknowledge(loadId);
                    if (!accepted)
                      throw new Error('This application load was replaced. Reload to reconnect.');
                    if (!newDraftsOffered) {
                      newDraftsOffered = true;
                      void import('./features/canvas/store')
                        .then(({ useCanvasStore }) =>
                          offerUnsavedNewDrafts((draft) => {
                            useCanvasStore
                              .getState()
                              .openInFocusedPanel(
                                draft.tabType,
                                `${draft.tabType}-draft:${crypto.randomUUID()}`,
                                draft.label,
                                {
                                  artifactDocument: draft.artifactDocument,
                                  recoveredDraft: draft.fields,
                                }
                              );
                          })
                        )
                        .catch((error: unknown) =>
                          console.warn('[Startup] Could not offer recovered drafts:', error)
                        );
                    }
                    if (!isBrowserOnly() && !nativeWorkspacesPublished) {
                      nativeWorkspacesPublished = true;
                      startupDisposers.push(installNativeDocumentWorkspacePublisher(loadId));
                      releaseNativeDocumentStartup();
                    }
                  }}
                />
              </CommandScopeProvider>
            </Providers>
          </ErrorBoundary>
        </React.StrictMode>
      );
    })().catch((error: unknown) => {
      disposeRendererStartup();
      console.error(`[Startup] ${stage} failed:`, error);
      root.render(<StartupSurface stage={stage} error={error} />);
    });
  }
}
