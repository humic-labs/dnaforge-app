import {
  toUserMessage,
  userMessage,
  userMessageValue,
  userMessageWithValues,
} from '@waypoint/user-messages';
import { confirmDialog } from '../../components/confirm-dialog-store';
import { platform } from '../../platform';
import { DEFAULT_PROJECT_DISPLAY_NAME } from '../../shared/first-project';
import {
  listImportableSheets,
  type LimsEntityKind,
  type LimsImportPlan,
  type LimsRegistrySummaryPage,
  type LimsSchemaDefinitionView,
} from '../../shared/lims';
import { findContainingPathBoundary, pathRelativeToBoundary } from '../../shared/path-boundary';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import {
  createImportAttemptId,
  importElapsedMs,
  importStartMark,
  trackImportCompleted,
  trackImportFailed,
  trackImportStarted,
  type ImportFailureStage,
} from '../import-wizard/public/import-telemetry';
import { createTrackedEmptyWorkspace } from '../workspace-loader/public/workspace-created-telemetry';
import type { ImportDoorKind, WizardStep } from './components/LimsImportWizard';
import { resolveImportSource } from './components/lims-import-source';
import { copyTabularSourceIntoWorkspace } from './components/tabular-file-copy';
import type { WorkbookReviewState, WorkbookReviewTab } from './components/workbook-review';
import {
  EntityArtifactProjectionError,
  recordImportedEntityArtifacts,
  type ImportedEntityImportPartition,
} from './import-entity-artifact-bridge';
import {
  persistImportedPrimerImportSet,
  recordImportedPrimers,
  type ImportedPrimerImportPartition,
} from './import-primer-bridge';
import {
  recordImportedProteins,
  type ImportedProteinImportPartition,
} from './import-protein-bridge';
import {
  acceptLimsImportReviewRecords,
  applyLimsImportReview,
  cancelLimsImportReview,
  executeLimsImportReview,
  inspectLimsImportReview,
  mapLimsImportReview as applyImportPlanColumnMappings,
  prepareLimsImportReview as createLimsImportPlan,
} from './import-review-client';
import { persistImportSet } from './import-set';
import { importReceiptMessage, sequenceRegistrationFailureMessage } from './import-user-messages';
import { buildWorkbookSheetPreviews, type LimsImportFileProvenance } from './ingress';
import { useLimsImportSessionStore } from './lims-import-session-store';
import { undoLimsImportBatch } from './operations';
import { emitLimsRegistrationChanged, isRegisterableOpenSequenceKind } from './register-open-sequence';

function errorMessageText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface LimsImportTelemetrySession {
  operationId: string;
  sourceNames: readonly string[];
  startedAt: number;
}

function startLimsImport(sourceNames: readonly string[]): LimsImportTelemetrySession {
  const operationId = createImportAttemptId();
  trackImportStarted(sourceNames, operationId);
  return { operationId, sourceNames, startedAt: importStartMark() };
}

function finishLimsImport(
  session: LimsImportTelemetrySession,
  input: {
    importedCount: number;
    hasDurableWrite?: boolean;
    failure?: { stage: ImportFailureStage; errorClass: string };
  }
): void {
  const completed = input.importedCount > 0 || input.hasDurableWrite === true;
  if (completed) {
    trackImportCompleted({
      operationId: session.operationId,
      sourcePaths: session.sourceNames,
      importedCount: input.importedCount,
      durationMs: importElapsedMs(session.startedAt),
    });
  }
  if (input.failure) {
    trackImportFailed({ operationId: session.operationId, ...input.failure });
  } else if (!completed) {
    trackImportFailed({
      operationId: session.operationId,
      stage: 'validate',
      errorClass: 'import_nothing_registered',
    });
  }
}

type RegistryReloader = () => Promise<LimsRegistrySummaryPage | null>;

let activeRegistryReloader: RegistryReloader | null = null;
let importMappingQueue: Promise<void> = Promise.resolve();
let confirmingAction = false;
let activeReviewSubscription: { id: string; dispose: () => void } | null = null;

function detachReviewSubscription(): void {
  if (!activeReviewSubscription) return;
  const current = activeReviewSubscription;
  activeReviewSubscription = null;
  current.dispose();
}

function syncReviewSubscription(reviewId: string | undefined): void {
  if (activeReviewSubscription?.id === reviewId) return;
  detachReviewSubscription();
  if (!reviewId) return;
  let disposed = false;
  let generation = 0;
  const detach = platform().importReview.onChanged((notice) => {
    if (notice.id !== reviewId) return;
    const requested = ++generation;
    void inspectLimsImportReview(reviewId)
      .then(({ document, plan }) => {
        const state = useLimsImportSessionStore.getState();
        if (disposed || requested !== generation || state.preview?.review?.id !== reviewId) return;
        if (document.phase === 'applied' || document.phase === 'partial') {
          if (state.applying) return;
          useLimsImportSessionStore.setState({
            messageTone: document.phase === 'partial' ? 'error' : 'success',
            message: importReceiptMessage(document.receipt, false),
            preview: null,
            wizardStep: null,
          });
          syncReviewSubscription(undefined);
          emitLimsRegistrationChanged();
          void reloadActiveRegistry();
          window.dispatchEvent(
            new CustomEvent('waypoint:workspace-files-changed', {
              detail: {
                workspaceRoot: document.workspaceRoot,
                revealPath: document.receipt?.artifactPaths[0] ?? null,
              },
            })
          );
        } else if (document.phase === 'cancelled') {
          useLimsImportSessionStore.setState({
            preview: null,
            wizardStep: null,
          });
          syncReviewSubscription(undefined);
        } else {
          useLimsImportSessionStore.setState((current) => ({
            preview: plan,
            ...(document.error
              ? {
                  messageTone: 'error' as const,
                  message: document.receipt
                    ? importReceiptMessage(document.receipt, false)
                    : toUserMessage(document.error, 'registry.importFailed'),
                }
              : { messageTone: current.messageTone, message: current.message }),
          }));
        }
      })
      .catch((error) => {
        if (!disposed && requested === generation) {
          useLimsImportSessionStore.setState({
            message: toUserMessage(error, 'registry.importFailed'),
          });
        }
      });
  });
  activeReviewSubscription = {
    id: reviewId,
    dispose: () => {
      disposed = true;
      detach();
    },
  };
}

function setSessionPreview(preview: LimsImportPlan | null): void {
  useLimsImportSessionStore.setState({ preview });
  syncReviewSubscription(preview?.review?.id);
}

function clearImportDraftState(options: { clearPendingSource?: boolean } = {}): void {
  detachReviewSubscription();
  useLimsImportSessionStore.setState((state) => ({
    preview: null,
    chosenKind: null,
    wizardStep: null,
    destinationRoot: null,
    importPlanDirty: false,
    ...(options.clearPendingSource
      ? {
          pendingSource: {
            sourcePath: undefined,
            content: undefined,
            arrayBuffer: undefined,
            dropFile: state.pendingSource.dropFile,
          },
        }
      : {}),
  }));
}

function workspaceNameForRoot(root: string): string | null {
  return useWorkspaceStore.getState().folders.find((folder) => folder.path === root)?.name ?? null;
}

async function reloadActiveRegistry(): Promise<void> {
  if (!activeRegistryReloader) return;
  await activeRegistryReloader();
}

export function registerLimsRegistryReloader(reloader: RegistryReloader): () => void {
  activeRegistryReloader = reloader;
  return () => {
    if (activeRegistryReloader === reloader) {
      activeRegistryReloader = null;
    }
  };
}

export function resetLimsImportServiceForTests(): void {
  detachReviewSubscription();
  activeRegistryReloader = null;
  importMappingQueue = Promise.resolve();
  confirmingAction = false;
  useLimsImportSessionStore.getState().resetForTests();
}

export function startLimsImportSession(initialDestinationPath: string | null = null): void {
  detachReviewSubscription();
  useLimsImportSessionStore.setState({
    message: null,
    chosenKind: null,
    workbookReview: null,
    preview: null,
    destinationRoot: initialDestinationPath,
    importPlanDirty: false,
    pendingSource: {
      sourcePath: undefined,
      content: undefined,
      arrayBuffer: undefined,
      dropFile: null,
    },
    wizardStep: 'type',
  });
}

export function openDroppedFileForLimsImport(file: File): void {
  startLimsImportSession();
  useLimsImportSessionStore.getState().setPendingDropFile(file);
}

export async function prepareLimsFileImport(
  file: File,
  schemas: LimsSchemaDefinitionView[]
): Promise<void> {
  useLimsImportSessionStore.setState({ message: null, lastImportBatch: null });
  const doorKind = useLimsImportSessionStore.getState().chosenKind;
  if (!doorKind) return;

  const forcedKind: LimsEntityKind | undefined = doorKind === 'sequence' ? undefined : doorKind;
  const { fileName, isWorkbook, text, arrayBuffer, sourcePath } = await resolveImportSource(
    { kind: 'file', file },
    (f) => platform().workspace.getPathForFile(f)
  );

  useLimsImportSessionStore.setState((state) => ({
    pendingSource: {
      ...state.pendingSource,
      sourcePath,
      content: text,
      arrayBuffer,
    },
  }));

  const nextPreview = await createLimsImportPlan({
    fileName,
    sourcePath,
    forcedKind,
    text,
    arrayBuffer,
  });

  if (isWorkbook && arrayBuffer && forcedKind) {
    const sheets = listImportableSheets(nextPreview.sheetDispositions);
    if (sheets.length > 1) {
      const tabs: WorkbookReviewTab[] = await Promise.all(
        sheets.map(async (sheet) => {
          try {
            const plan = await createLimsImportPlan({
              fileName,
              sourcePath,
              forcedKind,
              arrayBuffer,
              sheetName: sheet.sheetName,
            });
            return {
              sheetName: sheet.sheetName,
              verdict: sheet.verdict,
              rowCount: sheet.rowCount,
              selected: true,
              plan,
            };
          } catch (error) {
            return {
              sheetName: sheet.sheetName,
              verdict: sheet.verdict,
              rowCount: sheet.rowCount,
              selected: true,
              plan: null,
              planError: errorMessageText(error),
            };
          }
        })
      );
      const activeSheet = sheets[0].sheetName;
      const review: WorkbookReviewState = {
        fileName,
        arrayBuffer,
        sourcePath,
        kind: forcedKind,
        schemas,
        tabs,
        activeSheet,
        gridPreviews: buildWorkbookSheetPreviews(
          arrayBuffer,
          sheets.map((sheet) => sheet.sheetName),
          { maxRows: 50, maxCols: 40 }
        ),
        phase: 'review',
      };
      const activePlan = tabs[0]?.plan ?? null;
      useLimsImportSessionStore.setState({
        workbookReview: review,
        preview: activePlan,
        importPlanDirty: false,
        wizardStep: 'file',
      });
      syncReviewSubscription(activePlan?.review?.id);
      return;
    }
  }

  useLimsImportSessionStore.setState({
    preview: nextPreview,
    importPlanDirty: false,
    wizardStep: 'review',
  });
  syncReviewSubscription(nextPreview.review?.id);
}

export async function prepareLimsPasteImport(raw: string, hasHeader: boolean): Promise<void> {
  useLimsImportSessionStore.setState({ message: null, lastImportBatch: null });
  const doorKind = useLimsImportSessionStore.getState().chosenKind;
  if (!doorKind || doorKind === 'sequence' || isRegisterableOpenSequenceKind(doorKind)) return;

  const forcedKind: LimsEntityKind = doorKind;
  const { fileName, text } = await resolveImportSource(
    { kind: 'paste', text: raw, kindLabel: forcedKind },
    (file) => platform().workspace.getPathForFile(file)
  );

  useLimsImportSessionStore.setState((state) => ({
    pendingSource: {
      ...state.pendingSource,
      sourcePath: undefined,
      content: text,
      arrayBuffer: undefined,
    },
  }));

  const nextPreview = await createLimsImportPlan({ fileName, forcedKind, text, hasHeader });
  useLimsImportSessionStore.setState({
    preview: nextPreview,
    importPlanDirty: false,
    wizardStep: 'review',
  });
  syncReviewSubscription(nextPreview.review?.id);
}

export async function openLimsScenarioReview(fileName: string, text: string): Promise<void> {
  useLimsImportSessionStore.setState({ message: null, lastImportBatch: null });
  const nextPreview = await createLimsImportPlan({ fileName, text, forcedKind: 'oligo' });
  useLimsImportSessionStore.setState({
    chosenKind: 'oligo',
    preview: nextPreview,
    importPlanDirty: false,
    wizardStep: 'review',
  });
  syncReviewSubscription(nextPreview.review?.id);
  useLimsImportSessionStore.getState().signalCollapseRegistry();
}

export function chooseLimsImportType(
  kind: ImportDoorKind,
  schemas: LimsSchemaDefinitionView[]
): void {
  const pendingFile = useLimsImportSessionStore.getState().pendingSource.dropFile;
  detachReviewSubscription();
  useLimsImportSessionStore.setState((state) => ({
    chosenKind: kind,
    preview: null,
    workbookReview: null,
    importPlanDirty: false,
    pendingSource: { ...state.pendingSource, dropFile: null },
  }));

  if (pendingFile) {
    void prepareLimsFileImport(pendingFile, schemas);
    return;
  }
  useLimsImportSessionStore.setState({ wizardStep: 'file' });
}

export async function gotoLimsWizardStep(step: WizardStep): Promise<void> {
  if (step === 'type') {
    if (useLimsImportSessionStore.getState().importPlanDirty) {
      if (confirmingAction) return;
      confirmingAction = true;
      let confirmed = false;
      try {
        confirmed = await confirmDialog({
          title: userMessage('dialog.discard-import-changes'),
          message: userMessage('dialog.discard-changes-to-this-import'),
          confirmLabel: userMessage('dialog.discard-changes'),
          destructive: true,
        });
      } finally {
        confirmingAction = false;
      }
      if (!confirmed) return;
    }
    detachReviewSubscription();
    useLimsImportSessionStore.setState({
      chosenKind: null,
      preview: null,
      workbookReview: null,
      importPlanDirty: false,
      wizardStep: step,
    });
    return;
  }
  useLimsImportSessionStore.setState({ wizardStep: step });
}

export function enqueueLimsImportPlanUpdate(
  updater: (plan: LimsImportPlan) => Promise<LimsImportPlan>
): void {
  useLimsImportSessionStore.setState({ importPlanDirty: true });
  const task = importMappingQueue.then(async () => {
    const current = useLimsImportSessionStore.getState().preview;
    if (!current) return;
    const next = await updater(current);
    if (useLimsImportSessionStore.getState().preview !== current) return;
    setSessionPreview(next);
  });
  importMappingQueue = task.catch((error) => {
    useLimsImportSessionStore.setState({
      message: toUserMessage(error, 'registry.importFailed'),
    });
  });
}

export function applyLimsImportColumnMappings(
  mappings: Array<{
    sourceColumn: string;
    mappedField?: string;
    mappingMode?: 'mapped' | 'source_only' | 'ignored';
  }>
): void {
  enqueueLimsImportPlanUpdate((current) =>
    applyImportPlanColumnMappings(
      current,
      mappings.map((mapping) => ({ ...mapping, confidence: 'user_overridden' }))
    )
  );
}

export function chooseLimsImportDestination(path: string | null): void {
  useLimsImportSessionStore.setState({ destinationRoot: path });
  if (path && useLimsImportSessionStore.getState().preview?.review) {
    const folders = useWorkspaceStore.getState().folders;
    enqueueLimsImportPlanUpdate((plan) =>
      executeLimsImportReview(plan, {
        kind: 'set-destination',
        workspaceRoot: findContainingPathBoundary(folders, path)?.path ?? path,
        destinationDir: path,
      })
    );
  }
}

export function setLimsImportRecordsAccepted(recordIds: string[], accepted: boolean): void {
  if (!useLimsImportSessionStore.getState().preview) return;
  enqueueLimsImportPlanUpdate((plan) =>
    acceptLimsImportReviewRecords(plan, recordIds, accepted)
  );
}

function saveActiveTabIntoReview(review: WorkbookReviewState): WorkbookReviewState {
  const activePlan = useLimsImportSessionStore.getState().preview;
  if (!activePlan) return review;
  return {
    ...review,
    tabs: review.tabs.map((tab) =>
      tab.sheetName === review.activeSheet ? { ...tab, plan: activePlan } : tab
    ),
  };
}

export async function selectLimsWorkbookReviewTab(sheetName: string): Promise<void> {
  const before = useLimsImportSessionStore.getState().workbookReview;
  if (!before || before.activeSheet === sheetName || before.phase !== 'review') return;
  await importMappingQueue;
  const review = useLimsImportSessionStore.getState().workbookReview;
  if (!review || review.activeSheet === sheetName || review.phase !== 'review') return;
  const saved = saveActiveTabIntoReview(review);
  const next = { ...saved, activeSheet: sheetName };
  const incoming = next.tabs.find((tab) => tab.sheetName === sheetName)?.plan ?? null;
  useLimsImportSessionStore.setState({
    workbookReview: next,
    preview: incoming,
    importPlanDirty: false,
  });
  syncReviewSubscription(incoming?.review?.id);
}

export function toggleLimsWorkbookReviewTabSelected(sheetName: string): void {
  useLimsImportSessionStore.setState((state) => {
    const review = state.workbookReview;
    if (!review || review.phase !== 'review') return state;
    return {
      workbookReview: {
        ...review,
        tabs: review.tabs.map((tab) =>
          tab.sheetName === sheetName ? { ...tab, selected: !tab.selected } : tab
        ),
      },
    };
  });
}

export function cancelLimsWorkbookReview(): void {
  const review = useLimsImportSessionStore.getState().workbookReview;
  for (const tab of review?.tabs ?? []) {
    if (tab.plan) {
      void cancelLimsImportReview(tab.plan).catch((error) =>
        useLimsImportSessionStore.setState({
          message: toUserMessage(error, 'registry.importFailed'),
        })
      );
    }
  }
  detachReviewSubscription();
  useLimsImportSessionStore.setState({
    workbookReview: null,
    preview: null,
    chosenKind: null,
    wizardStep: null,
    importPlanDirty: false,
  });
}

export function finishLimsWorkbookReview(): void {
  cancelLimsWorkbookReview();
  useLimsImportSessionStore.getState().signalExpandRegistry();
}

export function dismissLimsImportPlan(): void {
  const current = useLimsImportSessionStore.getState().preview;
  if (current) {
    void cancelLimsImportReview(current).catch((error) =>
      useLimsImportSessionStore.setState({
        message: toUserMessage(error, 'registry.importFailed'),
      })
    );
  }
  clearImportDraftState();
  useLimsImportSessionStore.getState().signalExpandRegistry();
}

export async function closeLimsImportPlan(): Promise<void> {
  if (useLimsImportSessionStore.getState().importPlanDirty) {
    if (confirmingAction) return;
    confirmingAction = true;
    let confirmed = false;
    try {
      confirmed = await confirmDialog({
        title: userMessage('dialog.discard-import-changes'),
        message: userMessage('dialog.discard-changes-to-this-import-plan'),
        confirmLabel: userMessage('dialog.discard-changes'),
        destructive: true,
      });
    } finally {
      confirmingAction = false;
    }
    if (!confirmed) return;
  }
  dismissLimsImportPlan();
}

async function applySequenceFileImport(
  currentPreview: LimsImportPlan,
  sourceName: string
): Promise<void> {
  const telemetry = startLimsImport([sourceName]);
  const state = useLimsImportSessionStore.getState();
  const record = currentPreview.records[0];
  const draftSequence = record?.entityDraft.fields.sequence as
    | { mode?: string; relPath?: string }
    | undefined;

  const sourcePath =
    (draftSequence?.mode === 'file' ? draftSequence.relPath : undefined) ??
    state.pendingSource.sourcePath;
  const pendingContent = state.pendingSource.content;

  if (!sourcePath && !pendingContent) {
    finishLimsImport(telemetry, {
      importedCount: 0,
      failure: { stage: 'validate', errorClass: 'sequence_source_missing' },
    });
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: userMessage(
        'registry.notice.cannot-register-this-sequence-no-source-file-or-content-re-drop-the-file-to-impo'
      ),
    });
    return;
  }

  const kind = 'sequence';
  const previewFileContentHash = record?.source.fileContentHash;
  const expectedSourceSha256 =
    typeof previewFileContentHash === 'string' &&
    /^sha256:[0-9a-f]{64}$/i.test(previewFileContentHash)
      ? previewFileContentHash.slice('sha256:'.length)
      : undefined;

  let targetRoot = state.destinationRoot;
  let createdWorkspaceName: string | null = null;
  const mintWorkspace = async (): Promise<void> => {
    const minted = await createTrackedEmptyWorkspace({ name: DEFAULT_PROJECT_DISPLAY_NAME });
    targetRoot = minted.rootPath;
    createdWorkspaceName = minted.displayName;
  };
  if (!targetRoot) {
    try {
      await mintWorkspace();
    } catch (error) {
      finishLimsImport(telemetry, {
        importedCount: 0,
        failure: { stage: 'write', errorClass: 'workspace_create_failed' },
      });
      throw error;
    }
  }

  useLimsImportSessionStore.setState({
    message: userMessageWithValues('registry.notice.importing-into', {
      value0: userMessageValue(
        createdWorkspaceName ?? workspaceNameForRoot(targetRoot!) ?? 'project'
      ),
    }),
  });

  const runRegister = () =>
    sourcePath
      ? platform().workspace.registerImportedSequence({
          sourcePath,
          targetRoot: targetRoot!,
          kind,
          expectedSourceSha256,
        })
      : platform().workspace.registerImportedSequenceFromContent({
          content: pendingContent!,
          fileName: sourceName,
          targetRoot: targetRoot!,
          kind,
          expectedSourceSha256,
        });

  let result: Awaited<ReturnType<typeof runRegister>>;
  try {
    try {
      result = await runRegister();
    } catch (err) {
      if (/unknown (?:workspace|project) root/i.test(errorMessageText(err))) {
        await mintWorkspace();
        result = await runRegister();
      } else {
        throw err;
      }
    }
  } catch (err) {
    finishLimsImport(telemetry, {
      importedCount: 0,
      failure: { stage: 'write', errorClass: 'sequence_registration_failed' },
    });
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: toUserMessage(err, 'registry.importFailed'),
    });
    clearImportDraftState();
    await reloadActiveRegistry();
    useLimsImportSessionStore.getState().signalExpandRegistry();
    return;
  }

  useLimsImportSessionStore.setState((current) => ({
    pendingSource: {
      ...current.pendingSource,
      sourcePath: undefined,
      content: undefined,
    },
  }));

  if (result.registered) {
    finishLimsImport(telemetry, { importedCount: result.entityIds.length });
    useLimsImportSessionStore.setState({
      message: userMessageWithValues('registry.notice.imported-into', {
        value0: userMessageValue(record?.entityDraft.name ?? sourceName),
        value1: userMessageValue(
          createdWorkspaceName ?? workspaceNameForRoot(targetRoot!) ?? 'the project'
        ),
      }),
      ...(result.batchId ? { lastImportBatch: { batchId: result.batchId, sourceName } } : {}),
    });
  } else {
    finishLimsImport(telemetry, {
      importedCount: 1,
      failure: { stage: 'validate', errorClass: 'sequence_not_registered' },
    });
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: sequenceRegistrationFailureMessage(result),
    });
  }

  clearImportDraftState();
  try {
    emitLimsRegistrationChanged();
    await reloadActiveRegistry();
    window.dispatchEvent(
      new CustomEvent('waypoint:workspace-files-changed', {
        detail: {
          workspaceRoot: targetRoot,
          createdNewWorkspace: Boolean(createdWorkspaceName),
          createdWorkspaceName,
          revealPath: result.destPath,
        },
      })
    );
    useLimsImportSessionStore.getState().signalExpandRegistry();
  } catch (error) {
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: toUserMessage(error, 'registry.refreshFailed'),
    });
    useLimsImportSessionStore.getState().signalExpandRegistry();
  }
}

async function applyPrimerFileImport(currentPreview: LimsImportPlan): Promise<void> {
  const telemetry = startLimsImport([currentPreview.sourceName]);
  const state = useLimsImportSessionStore.getState();
  const folders = useWorkspaceStore.getState().folders;
  const orderLabel = currentPreview.records.some(
    (record) => record.entityDraft.kind === 'rna_oligo'
  )
    ? 'RNA oligos'
    : 'DNA oligos';
  let targetRoot = state.destinationRoot;
  let createdWorkspaceName: string | null = null;

  if (!targetRoot) {
    try {
      const minted = await createTrackedEmptyWorkspace({ name: DEFAULT_PROJECT_DISPLAY_NAME });
      targetRoot = minted.rootPath;
      createdWorkspaceName = minted.displayName;
    } catch (error) {
      finishLimsImport(telemetry, {
        importedCount: 0,
        failure: { stage: 'write', errorClass: 'workspace_create_failed' },
      });
      throw error;
    }
  }
  useLimsImportSessionStore.setState({
    message: userMessageWithValues('registry.notice.importing-into-1', {
      value0: userMessageValue(orderLabel),
      value1: userMessageValue(
        createdWorkspaceName ?? workspaceNameForRoot(targetRoot) ?? 'project'
      ),
    }),
  });
  const workspaceRoot = findContainingPathBoundary(folders, targetRoot)?.path ?? targetRoot;
  let summary: Awaited<ReturnType<typeof recordImportedPrimers>>;
  try {
    const { sourcePath, content: text, arrayBuffer } = state.pendingSource;
    summary = await recordImportedPrimers(currentPreview, {
      workspaceRoot,
      destinationDir: targetRoot,
      source: {
        ...(sourcePath ? { sourcePath } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(arrayBuffer ? { arrayBuffer } : {}),
      },
    });
  } catch (err) {
    finishLimsImport(telemetry, {
      importedCount: 0,
      failure: { stage: 'write', errorClass: 'primer_import_failed' },
    });
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: toUserMessage(err, 'registry.importFailed'),
    });
    return;
  }
  finishLimsImport(telemetry, {
    importedCount: summary.added,
    failure:
      summary.failed > 0 ? { stage: 'write', errorClass: 'primer_items_failed' } : undefined,
  });

  useLimsImportSessionStore.setState({
    messageTone:
      summary.importSetError || (summary.failed > 0 && summary.added === 0) ? 'error' : 'success',
    message: userMessageWithValues('registry.notice.entities-0-links-skipped', {
      value0: userMessageValue(summary.added),
      value1: userMessageValue(summary.skipped),
      value2: userMessageValue(summary.failed ? ` (${summary.failed} failed)` : ''),
      value3: userMessageValue(
        summary.importSetError
          ? ` — entities were saved, but spreadsheet provenance failed: ${toUserMessage(summary.importSetError, 'registry.provenanceFailed')}`
          : ''
      ),
    }),
  });
  emitLimsRegistrationChanged();
  await reloadActiveRegistry();
  window.dispatchEvent(
    new CustomEvent('waypoint:workspace-files-changed', {
      detail: { workspaceRoot },
    })
  );
  clearImportDraftState({ clearPendingSource: true });
  useLimsImportSessionStore.getState().signalExpandRegistry();
}

async function applyProteinFileImport(currentPreview: LimsImportPlan): Promise<void> {
  const telemetry = startLimsImport([currentPreview.sourceName]);
  const state = useLimsImportSessionStore.getState();
  const folders = useWorkspaceStore.getState().folders;
  let destinationDir = state.destinationRoot;
  if (!destinationDir) {
    const minted = await createTrackedEmptyWorkspace({ name: DEFAULT_PROJECT_DISPLAY_NAME });
    destinationDir = minted.rootPath;
  }
  const workspaceRoot =
    findContainingPathBoundary(folders, destinationDir)?.path ?? destinationDir;
  const { sourcePath, content: text, arrayBuffer } = state.pendingSource;
  let summary: Awaited<ReturnType<typeof recordImportedProteins>>;
  try {
    summary = await recordImportedProteins(currentPreview, {
      workspaceRoot,
      destinationDir,
      source: {
        ...(sourcePath ? { sourcePath } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(arrayBuffer ? { arrayBuffer } : {}),
      },
    });
  } catch (error) {
    finishLimsImport(telemetry, {
      importedCount: 0,
      failure: { stage: 'write', errorClass: 'protein_import_failed' },
    });
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: toUserMessage(error, 'registry.importFailed'),
    });
    return;
  }
  finishLimsImport(telemetry, {
    importedCount: summary.added,
    failure:
      summary.failed > 0 ? { stage: 'write', errorClass: 'protein_items_failed' } : undefined,
  });
  useLimsImportSessionStore.setState({
    messageTone:
      summary.importSetError || summary.reconciliationRequired.length > 0 || summary.failed > 0
        ? 'error'
        : 'success',
    message: userMessageWithValues('registry.notice.entities-0-links-skipped-2', {
      value0: userMessageValue(summary.added),
      value1: userMessageValue(summary.skipped),
      value2: userMessageValue(summary.failed ? ` (${summary.failed} failed)` : ''),
      value3: userMessageValue(
        summary.reconciliationRequired.length > 0
          ? ` (${summary.reconciliationRequired.length} saved; Registry reconciliation required)`
          : ''
      ),
      value4: userMessageValue(
        summary.importSetError
          ? ` — proteins were saved, but spreadsheet provenance failed: ${toUserMessage(summary.importSetError, 'registry.provenanceFailed')}`
          : ''
      ),
    }),
  });
  emitLimsRegistrationChanged();
  try {
    await reloadActiveRegistry();
    window.dispatchEvent(
      new CustomEvent('waypoint:workspace-files-changed', {
        detail: { workspaceRoot, revealPath: summary.artifactRelativePaths[0] ?? null },
      })
    );
  } catch (error) {
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: toUserMessage(error, 'registry.refreshFailed'),
    });
  }
  clearImportDraftState({ clearPendingSource: true });
  useLimsImportSessionStore.getState().signalExpandRegistry();
}

export async function importAllLimsWorkbookReviewTabs(): Promise<void> {
  if (useLimsImportSessionStore.getState().applying) return;
  useLimsImportSessionStore.setState({ applying: true });
  try {
    await importMappingQueue;
    const state = useLimsImportSessionStore.getState();
    const base = state.workbookReview;
    if (!base) return;
    const review = saveActiveTabIntoReview(base);
    const telemetry = startLimsImport([review.fileName]);
    const folders = useWorkspaceStore.getState().folders;

    const isPrimerImport = review.kind === 'oligo' || review.kind === 'rna_oligo';
    const isProteinImport = review.kind === 'protein';
    let targetRoot = state.destinationRoot;
    if (!targetRoot) {
      try {
        const minted = await createTrackedEmptyWorkspace({ name: DEFAULT_PROJECT_DISPLAY_NAME });
        targetRoot = minted.rootPath;
      } catch (error) {
        finishLimsImport(telemetry, {
          importedCount: 0,
          failure: { stage: 'write', errorClass: 'workspace_create_failed' },
        });
        throw error;
      }
    }
    const workspaceRoot = findContainingPathBoundary(folders, targetRoot)?.path ?? targetRoot;
    let fileProvenance: LimsImportFileProvenance | undefined;
    if (
      !platform().runtime.getProfile().isElectron &&
      (review.sourcePath || review.arrayBuffer)
    ) {
      if (!isPrimerImport) {
        try {
          const copy = await copyTabularSourceIntoWorkspace(targetRoot, {
            fileName: review.fileName,
            sourcePath: review.sourcePath,
            arrayBuffer: review.arrayBuffer,
          });
          fileProvenance = {
            managedRelPath: pathRelativeToBoundary(copy.destPath, workspaceRoot) ?? copy.relPath,
            workspaceRootPath: workspaceRoot,
          };
        } catch (error) {
          finishLimsImport(telemetry, {
            importedCount: 0,
            failure: { stage: 'write', errorClass: 'tabular_copy_failed' },
          });
          useLimsImportSessionStore.setState({
            messageTone: 'error',
            message: toUserMessage(error, 'registry.importFailed'),
          });
          return;
        }
      }
    }
    const importing: WorkbookReviewState = { ...review, phase: 'importing' };
    useLimsImportSessionStore.setState({ workbookReview: importing });

    let importedAny = false;
    let importedCount = 0;
    let failedCount = 0;
    let firstArtifactPath: string | null = null;
    const importedPrimerPartitions: ImportedPrimerImportPartition[] = [];
    const importedProteinPartitions: ImportedProteinImportPartition[] = [];
    const importedEntityPartitions: ImportedEntityImportPartition[] = [];
    const tabs: WorkbookReviewTab[] = [];
    for (const tab of importing.tabs) {
      if (!tab.selected) {
        tabs.push({ ...tab, outcome: undefined });
        continue;
      }

      let plan = tab.plan;
      if (!plan) {
        try {
          plan = await createLimsImportPlan({
            fileName: importing.fileName,
            sourcePath: importing.sourcePath,
            forcedKind: importing.kind,
            arrayBuffer: importing.arrayBuffer,
            sheetName: tab.sheetName,
          });
        } catch (error) {
          failedCount += 1;
          tabs.push({
            ...tab,
            outcome: {
              sheetName: tab.sheetName,
              status: 'failed',
              added: 0,
              skipped: 0,
              flagged: 0,
              error: toUserMessage(errorMessageText(error), 'operation.failed'),
            },
          });
          continue;
        }
      }
      try {
        if (isPrimerImport) {
          const summary = await recordImportedPrimers(plan, {
            workspaceRoot,
            destinationDir: targetRoot,
            persistImportSet: false,
          });
          if (summary.members.length > 0) importedPrimerPartitions.push(summary.partition);
          firstArtifactPath ??= summary.artifactRelativePaths[0] ?? null;
          importedAny = true;
          importedCount += summary.added;
          failedCount += summary.failed;
          tabs.push({
            ...tab,
            plan,
            outcome: {
              sheetName: tab.sheetName,
              status: 'imported',
              kind: review.kind,
              added: summary.added,
              skipped: summary.skipped,
              flagged: summary.failed,
            },
          });
          continue;
        }
        if (isProteinImport) {
          const summary = await recordImportedProteins(plan, {
            workspaceRoot,
            destinationDir: targetRoot,
            fileProvenance,
            persistImportSet: false,
          });
          if (summary.members.length > 0) importedProteinPartitions.push(summary.partition);
          firstArtifactPath ??= summary.artifactRelativePaths[0] ?? null;
          importedAny = true;
          importedCount += summary.added;
          failedCount += summary.failed;
          tabs.push({
            ...tab,
            plan,
            outcome: {
              sheetName: tab.sheetName,
              status: 'imported',
              kind: 'protein',
              added: summary.added,
              skipped: summary.skipped,
              flagged: summary.failed + summary.reconciliationRequired.length,
            },
          });
          continue;
        }
        const recorded = await recordImportedEntityArtifacts({
          plan,
          workspaceRoot,
          destinationDir: targetRoot,
          fileProvenance,
          persistImportSet: false,
        });
        const result = recorded.applyResult;
        if (recorded.members.length > 0) importedEntityPartitions.push(recorded.partition);
        firstArtifactPath ??= recorded.artifactPaths[0] ?? null;
        importedAny = true;
        importedCount += result.insertedEntities;
        const flagged = plan.records.filter(
          (r) =>
            r.accepted &&
            r.action === 'create' &&
            r.entityDraft.registrationStatus === 'unresolved'
        ).length;
        tabs.push({
          ...tab,
          plan,
          outcome: {
            sheetName: tab.sheetName,
            status: 'imported',
            kind: plan.records.find((r) => r.accepted)?.entityDraft.kind ?? importing.kind,
            added: result.insertedEntities,
            skipped: result.skipped,
            flagged,
          },
        });
      } catch (error) {
        failedCount += 1;
        tabs.push({
          ...tab,
          plan,
          outcome: {
            sheetName: tab.sheetName,
            status: 'failed',
            added: 0,
            skipped: 0,
            flagged: 0,
            error: toUserMessage(errorMessageText(error), 'operation.failed'),
          },
        });
      }
    }

    if (isPrimerImport && importedPrimerPartitions.length > 0) {
      try {
        await persistImportedPrimerImportSet({
          partitions: importedPrimerPartitions,
          workspaceRoot,
          destinationDir: targetRoot,
          source: {
            ...(review.sourcePath ? { sourcePath: review.sourcePath } : {}),
            ...(review.arrayBuffer ? { arrayBuffer: review.arrayBuffer } : {}),
          },
          commitMessage: `Record ${importedPrimerPartitions.length}-sheet oligo import set`,
        });
      } catch (error) {
        failedCount += 1;
        useLimsImportSessionStore.setState({
          messageTone: 'error',
          message: toUserMessage(error, 'registry.provenanceFailed'),
        });
      }
    }
    if (isProteinImport && importedProteinPartitions.length > 0) {
      try {
        await persistImportSet({
          partitions: importedProteinPartitions,
          workspaceRoot,
          destinationDir: targetRoot,
          source: {
            ...(review.sourcePath ? { sourcePath: review.sourcePath } : {}),
            ...(review.arrayBuffer ? { arrayBuffer: review.arrayBuffer } : {}),
          },
          commitMessage: `Record ${importedProteinPartitions.length}-sheet protein import set`,
        });
      } catch (error) {
        failedCount += 1;
        useLimsImportSessionStore.setState({
          messageTone: 'error',
          message: toUserMessage(error, 'registry.provenanceFailed'),
        });
      }
    }
    if (!isPrimerImport && !isProteinImport && importedEntityPartitions.length > 0) {
      try {
        await persistImportSet({
          partitions: importedEntityPartitions,
          workspaceRoot,
          destinationDir: targetRoot,
          source: {
            ...(review.sourcePath ? { sourcePath: review.sourcePath } : {}),
            ...(review.arrayBuffer ? { arrayBuffer: review.arrayBuffer } : {}),
          },
          commitMessage: `Record ${importedEntityPartitions.length}-sheet entity import set`,
        });
      } catch (error) {
        failedCount += 1;
        useLimsImportSessionStore.setState({
          messageTone: 'error',
          message: toUserMessage(error, 'registry.provenanceFailed'),
        });
      }
    }

    finishLimsImport(telemetry, {
      importedCount,
      failure:
        failedCount > 0 ? { stage: 'write', errorClass: 'workbook_items_failed' } : undefined,
    });

    if (importedAny) {
      emitLimsRegistrationChanged();
      await reloadActiveRegistry();

      const revealPath = firstArtifactPath ?? fileProvenance?.managedRelPath;
      if (revealPath) {
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', {
            detail: {
              workspaceRoot,
              revealPath: revealPath ?? fileProvenance?.managedRelPath ?? null,
            },
          })
        );
      }
      useLimsImportSessionStore.setState({ destinationRoot: null });
    }

    if (useLimsImportSessionStore.getState().workbookReview !== importing) return;
    detachReviewSubscription();
    useLimsImportSessionStore.setState({
      workbookReview: { ...importing, tabs, phase: 'done' },
      preview: null,
      importPlanDirty: false,
    });
  } finally {
    useLimsImportSessionStore.setState({ applying: false });
  }
}

export async function applyActiveLimsImport(): Promise<void> {
  if (useLimsImportSessionStore.getState().applying) return;
  useLimsImportSessionStore.setState({ applying: true });
  try {
    await importMappingQueue;
    const state = useLimsImportSessionStore.getState();
    const currentPreview = state.preview;
    if (!currentPreview) return;
    const sourceName = currentPreview.sourceName;
    useLimsImportSessionStore.setState({ messageTone: 'success' });

    if (currentPreview.review) {
      const telemetry = startLimsImport([sourceName]);
      const folders = useWorkspaceStore.getState().folders;
      let targetRoot = state.destinationRoot;
      if (!targetRoot) {
        targetRoot = (await createTrackedEmptyWorkspace({ name: DEFAULT_PROJECT_DISPLAY_NAME }))
          .rootPath;
      }
      const workspaceRoot = findContainingPathBoundary(folders, targetRoot)?.path ?? targetRoot;
      let document;
      try {
        document = await applyLimsImportReview(currentPreview, workspaceRoot, targetRoot);
      } catch (error) {
        finishLimsImport(telemetry, {
          importedCount: 0,
          failure: { stage: 'write', errorClass: 'import_review_apply_failed' },
        });
        useLimsImportSessionStore.setState({
          messageTone: 'error',
          message: toUserMessage(error, 'registry.importFailed'),
        });
        return;
      }
      const receipt = document.receipt!;
      const partialErrorClass = currentPreview.records.some(
        (record) => record.accepted && record.entityDraft.kind === 'protein'
      )
        ? 'protein_items_failed'
        : currentPreview.records.some(
              (record) =>
                record.accepted &&
                (record.entityDraft.kind === 'oligo' || record.entityDraft.kind === 'rna_oligo')
            )
          ? 'primer_items_failed'
          : 'import_review_partial';
      finishLimsImport(telemetry, {
        importedCount: receipt.imported,
        hasDurableWrite: receipt.changed === true && receipt.artifactPaths.length > 0,
        ...(receipt.failed
          ? { failure: { stage: 'write' as const, errorClass: partialErrorClass } }
          : {}),
      });
      useLimsImportSessionStore.setState({
        messageTone: receipt.failed ? 'error' : 'success',
        message: importReceiptMessage(receipt),
        ...(receipt.batchId ? { lastImportBatch: { batchId: receipt.batchId, sourceName } } : {}),
      });
      emitLimsRegistrationChanged();
      try {
        await reloadActiveRegistry();
      } catch (error) {
        useLimsImportSessionStore.setState({
          messageTone: 'error',
          message: toUserMessage(error, 'registry.refreshFailed'),
        });
      }
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot, revealPath: receipt.artifactPaths[0] ?? null },
        })
      );
      clearImportDraftState();
      useLimsImportSessionStore.getState().signalExpandRegistry();
      return;
    }

    const hasAcceptedDnaSequenceRecord = currentPreview.records.some(
      (record) => record.accepted && isRegisterableOpenSequenceKind(record.entityDraft.kind)
    );
    if (
      (currentPreview.sourceKind === 'genbank' || currentPreview.sourceKind === 'fasta') &&
      hasAcceptedDnaSequenceRecord
    ) {
      await applySequenceFileImport(currentPreview, sourceName);
      return;
    }

    if (
      currentPreview.records.some(
        (r) =>
          r.accepted &&
          r.action === 'create' &&
          (r.entityDraft.kind === 'oligo' || r.entityDraft.kind === 'rna_oligo')
      )
    ) {
      await applyPrimerFileImport(currentPreview);
      return;
    }
    if (
      currentPreview.records.some(
        (record) =>
          record.accepted && record.action === 'create' && record.entityDraft.kind === 'protein'
      )
    ) {
      await applyProteinFileImport(currentPreview);
      return;
    }

    const telemetry = startLimsImport([sourceName]);
    const folders = useWorkspaceStore.getState().folders;
    let fileProvenance: LimsImportFileProvenance | undefined;
    let tabularRoot = state.destinationRoot;
    if (!tabularRoot) {
      const minted = await createTrackedEmptyWorkspace({ name: DEFAULT_PROJECT_DISPLAY_NAME });
      tabularRoot = minted.rootPath;
    }
    const workspaceRoot = findContainingPathBoundary(folders, tabularRoot)?.path ?? tabularRoot;
    const { sourcePath: srcPath, content: srcText, arrayBuffer: srcBuf } = state.pendingSource;
    if (!currentPreview.review && (srcPath || srcText || srcBuf)) {
      try {
        const copy = await copyTabularSourceIntoWorkspace(tabularRoot, {
          fileName: sourceName,
          sourcePath: srcPath,
          text: srcText,
          arrayBuffer: srcBuf,
        });
        fileProvenance = {
          managedRelPath: pathRelativeToBoundary(copy.destPath, workspaceRoot) ?? copy.relPath,
          workspaceRootPath: workspaceRoot,
        };
      } catch (err) {
        finishLimsImport(telemetry, {
          importedCount: 0,
          failure: { stage: 'write', errorClass: 'tabular_copy_failed' },
        });
        useLimsImportSessionStore.setState({
          messageTone: 'error',
          message: toUserMessage(err, 'registry.importFailed'),
        });
        return;
      }
    }
    let recorded: Awaited<ReturnType<typeof recordImportedEntityArtifacts>>;
    try {
      recorded = await recordImportedEntityArtifacts({
        plan: currentPreview,
        workspaceRoot,
        destinationDir: tabularRoot,
        fileProvenance,
        source: {
          ...(srcPath ? { sourcePath: srcPath } : {}),
          ...(srcText !== undefined ? { text: srcText } : {}),
          ...(srcBuf ? { arrayBuffer: srcBuf } : {}),
        },
      });
    } catch (error) {
      finishLimsImport(telemetry, {
        importedCount: 0,
        failure: {
          stage: 'write',
          errorClass:
            error instanceof EntityArtifactProjectionError
              ? 'tabular_projection_failed'
              : 'tabular_artifact_write_failed',
        },
      });
      useLimsImportSessionStore.setState({
        messageTone: 'error',
        message: toUserMessage(error, 'registry.importFailed'),
      });
      if (error instanceof EntityArtifactProjectionError) {
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', {
            detail: {
              workspaceRoot,
              revealPath: error.artifactPaths[0] ?? null,
            },
          })
        );
      }
      return;
    }
    const result = recorded.applyResult;
    finishLimsImport(telemetry, { importedCount: result.insertedEntities });
    if (recorded.importSetError) {
      useLimsImportSessionStore.setState({
        messageTone: 'error',
        message: userMessageWithValues(
          'registry.notice.entities-were-saved-but-spreadsheet-provenance-failed',
          {
            value0: userMessageValue(result.insertedEntities),
            value1: userMessageValue(
              toUserMessage(recorded.importSetError, 'registry.provenanceFailed')
            ),
          }
        ),
      });
    } else {
      useLimsImportSessionStore.setState({
        message: userMessageWithValues('registry.notice.entities-links-skipped', {
          value0: userMessageValue(result.insertedEntities),
          value1: userMessageValue(result.insertedLinks),
          value2: userMessageValue(result.skipped),
        }),
      });
    }
    useLimsImportSessionStore.setState({
      lastImportBatch: { batchId: result.batchId, sourceName },
    });
    emitLimsRegistrationChanged();
    await reloadActiveRegistry();

    const revealPath = recorded.artifactPaths[0] ?? fileProvenance?.managedRelPath;
    if (revealPath) {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: {
            workspaceRoot,
            revealPath,
          },
        })
      );
    }

    clearImportDraftState({ clearPendingSource: true });
    useLimsImportSessionStore.getState().signalExpandRegistry();
  } finally {
    useLimsImportSessionStore.setState({ applying: false });
  }
}

export async function undoLastLimsImport(): Promise<void> {
  const lastImportBatch = useLimsImportSessionStore.getState().lastImportBatch;
  if (!lastImportBatch || confirmingAction) return;
  confirmingAction = true;
  let confirmed = false;
  try {
    confirmed = await confirmDialog({
      title: userMessage('dialog.undo-import'),
      message: userMessageWithValues('dialog.undo-import-from-source', {
        value0: userMessageValue(lastImportBatch.sourceName),
      }),
      confirmLabel: userMessage('dialog.undo-import-action'),
      destructive: true,
    });
  } finally {
    confirmingAction = false;
  }
  if (!confirmed) return;
  const activeBatch = useLimsImportSessionStore.getState().lastImportBatch;
  if (!activeBatch || activeBatch.batchId !== lastImportBatch.batchId) return;

  let result: Awaited<ReturnType<typeof undoLimsImportBatch>>;
  try {
    result = await undoLimsImportBatch({
      batchId: activeBatch.batchId,
      actor: 'local-user',
    });
  } catch (error) {
    useLimsImportSessionStore.setState({
      messageTone: 'error',
      message: toUserMessage(error, 'registry.importFailed'),
    });
    return;
  }
  useLimsImportSessionStore.setState({
    lastImportBatch: null,
    message: userMessageWithValues('registry.notice.undid-import-entities-links-archived', {
      value0: userMessageValue(result.tombstonedEntities),
      value1: userMessageValue(result.tombstonedLinks),
    }),
  });
  emitLimsRegistrationChanged();
  await reloadActiveRegistry();
  useLimsImportSessionStore.getState().signalExpandRegistry();
}
