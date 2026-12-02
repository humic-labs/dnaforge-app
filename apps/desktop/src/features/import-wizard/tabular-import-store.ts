import type { TabularImportEntry } from './tabular-import';
import {
  openTabularImportWizard,
  useImportWizardStore,
  type TabularImportRequest,
} from './import-wizard-store';

export interface TabularImportStore {
  request: TabularImportRequest | null;
  openTabularImportWizard: (entries: TabularImportEntry[]) => Promise<TabularImportEntry[] | null>;
  resolveCurrent: (confirmed: TabularImportEntry[] | null) => void;
}

function projectTabularStore(
  state: ReturnType<typeof useImportWizardStore.getState>
): TabularImportStore {
  return {
    request: state.tabularRequest,
    openTabularImportWizard: state.openTabularImportWizard,
    resolveCurrent: state.resolveTabularCurrent,
  };
}

export function useTabularImportStore<T>(selector: (state: TabularImportStore) => T): T {
  return useImportWizardStore((state) => selector(projectTabularStore(state)));
}

useTabularImportStore.getState = (): TabularImportStore =>
  projectTabularStore(useImportWizardStore.getState());

export { openTabularImportWizard };
