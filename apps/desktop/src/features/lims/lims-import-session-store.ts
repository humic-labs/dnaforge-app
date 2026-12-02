import type { UserMessage } from '@waypoint/user-messages';
import { create } from 'zustand';
import type { LimsImportPlan } from '@waypoint/scientific-artifacts/shared/lims';
import type { ImportDoorKind, WizardStep } from './components/LimsImportWizard';
import type { WorkbookReviewState } from './components/workbook-review';

export interface LimsImportBatchNotice {
  batchId: string;
  sourceName: string;
}

export interface LimsImportPendingSource {
  sourcePath: string | undefined;
  content: string | undefined;
  arrayBuffer: ArrayBuffer | undefined;
  dropFile: File | null;
}

export interface LimsImportSessionState {
  wizardStep: WizardStep | null;
  chosenKind: ImportDoorKind | null;
  preview: LimsImportPlan | null;
  workbookReview: WorkbookReviewState | null;
  destinationRoot: string | null;
  importPlanDirty: boolean;
  lastImportBatch: LimsImportBatchNotice | null;
  message: UserMessage | null;
  messageTone: 'success' | 'error';
  applying: boolean;
  pendingSource: LimsImportPendingSource;
  expandRegistrySignal: number;
  collapseRegistrySignal: number;
  setMessage: (
    value: UserMessage | null | ((current: UserMessage | null) => UserMessage | null)
  ) => void;
  setMessageTone: (
    value: 'success' | 'error' | ((current: 'success' | 'error') => 'success' | 'error')
  ) => void;
  setWizardStep: (step: WizardStep | null) => void;
  setDestinationRoot: (path: string | null) => void;
  setLastImportBatch: (batch: LimsImportBatchNotice | null) => void;
  setPreview: (preview: LimsImportPlan | null) => void;
  setPendingDropFile: (file: File | null) => void;
  signalExpandRegistry: () => void;
  signalCollapseRegistry: () => void;
  resetForTests: () => void;
}

const EMPTY_PENDING_SOURCE: LimsImportPendingSource = {
  sourcePath: undefined,
  content: undefined,
  arrayBuffer: undefined,
  dropFile: null,
};

function initialSessionData() {
  return {
    wizardStep: null as WizardStep | null,
    chosenKind: null as ImportDoorKind | null,
    preview: null as LimsImportPlan | null,
    workbookReview: null as WorkbookReviewState | null,
    destinationRoot: null as string | null,
    importPlanDirty: false,
    lastImportBatch: null as LimsImportBatchNotice | null,
    message: null as UserMessage | null,
    messageTone: 'success' as 'success' | 'error',
    applying: false,
    pendingSource: { ...EMPTY_PENDING_SOURCE },
    expandRegistrySignal: 0,
    collapseRegistrySignal: 0,
  };
}

export const useLimsImportSessionStore = create<LimsImportSessionState>((set) => ({
  ...initialSessionData(),
  setMessage: (value) =>
    set((state) => ({
      message: typeof value === 'function' ? value(state.message) : value,
    })),
  setMessageTone: (value) =>
    set((state) => ({
      messageTone: typeof value === 'function' ? value(state.messageTone) : value,
    })),
  setWizardStep: (wizardStep) => set({ wizardStep }),
  setDestinationRoot: (destinationRoot) => set({ destinationRoot }),
  setLastImportBatch: (lastImportBatch) => set({ lastImportBatch }),
  setPreview: (preview) => set({ preview }),
  setPendingDropFile: (dropFile) =>
    set((state) => ({
      pendingSource: { ...state.pendingSource, dropFile },
    })),
  signalExpandRegistry: () =>
    set((state) => ({ expandRegistrySignal: state.expandRegistrySignal + 1 })),
  signalCollapseRegistry: () =>
    set((state) => ({ collapseRegistrySignal: state.collapseRegistrySignal + 1 })),
  resetForTests: () => set(initialSessionData()),
}));
