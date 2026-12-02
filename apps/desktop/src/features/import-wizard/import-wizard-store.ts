import { create } from 'zustand';
import type { ImportItem, ImportWizardState } from '../workspace-loader/public/import-wizard-state';
import type { ImportDestination } from '../workspace-loader/public/resolve-import-destination';
import type { TabularImportEntry } from './tabular-import';

export interface ImportWizardOutcome {
  items: ImportItem[];
  destination: ImportDestination;
  importIntent?: ImportWizardState['importIntent'];
  agentRequested: boolean;
}

interface ImportWizardRequest {
  readonly id: string;
  phase: 'reviewing' | 'confirmed' | 'cancelled' | 'superseded';
  initial: ImportWizardState;
  resolve: (outcome: ImportWizardOutcome | null) => void;
}

export interface TabularImportRequest {
  readonly id: string;
  phase: 'reviewing' | 'confirmed' | 'cancelled' | 'superseded';
  entries: TabularImportEntry[];
  resolve: (confirmed: TabularImportEntry[] | null) => void;
}

interface ImportWizardStore {
  request: ImportWizardRequest | null;
  tabularRequest: TabularImportRequest | null;
  openImportWizard: (initial: ImportWizardState) => Promise<ImportWizardOutcome | null>;
  resolveCurrent: (outcome: ImportWizardOutcome | null, requestId?: string) => void;
  openTabularImportWizard: (entries: TabularImportEntry[]) => Promise<TabularImportEntry[] | null>;
  resolveTabularCurrent: (confirmed: TabularImportEntry[] | null, requestId?: string) => void;
}

export const useImportWizardStore = create<ImportWizardStore>((set, get) => ({
  request: null,
  tabularRequest: null,

  openImportWizard: (initial) =>
    new Promise<ImportWizardOutcome | null>((resolve) => {
      const prev = get().request;
      const prevTabular = get().tabularRequest;
      const request: ImportWizardRequest = {
        id: crypto.randomUUID(),
        phase: 'reviewing',
        initial,
        resolve,
      };
      set({ request, tabularRequest: null });
      if (prev) {
        prev.phase = 'superseded';
        prev.resolve(null);
      }
      if (prevTabular) {
        prevTabular.phase = 'superseded';
        prevTabular.resolve(null);
      }
    }),

  resolveCurrent: (outcome, requestId) => {
    const current = get().request;
    if (!current || current.phase !== 'reviewing' || (requestId && current.id !== requestId))
      return;
    current.phase = outcome ? 'confirmed' : 'cancelled';
    set({ request: null });
    current.resolve(outcome);
  },

  openTabularImportWizard: (entries) =>
    new Promise<TabularImportEntry[] | null>((resolve) => {
      const prev = get().request;
      const prevTabular = get().tabularRequest;
      const tabularRequest: TabularImportRequest = {
        id: crypto.randomUUID(),
        phase: 'reviewing',
        entries,
        resolve,
      };
      set({ request: null, tabularRequest });
      if (prev) {
        prev.phase = 'superseded';
        prev.resolve(null);
      }
      if (prevTabular) {
        prevTabular.phase = 'superseded';
        prevTabular.resolve(null);
      }
    }),

  resolveTabularCurrent: (confirmed, requestId) => {
    const current = get().tabularRequest;
    if (!current || current.phase !== 'reviewing' || (requestId && current.id !== requestId))
      return;
    current.phase = confirmed ? 'confirmed' : 'cancelled';
    set({ tabularRequest: null });
    current.resolve(confirmed);
  },
}));

export function openImportWizard(initial: ImportWizardState): Promise<ImportWizardOutcome | null> {
  return useImportWizardStore.getState().openImportWizard(initial);
}

export function openTabularImportWizard(
  entries: TabularImportEntry[]
): Promise<TabularImportEntry[] | null> {
  return useImportWizardStore.getState().openTabularImportWizard(entries);
}
