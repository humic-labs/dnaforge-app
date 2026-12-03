import { platform } from '../../platform';
import { ImportWizardModal } from './ImportWizardModal';
import { TabularImportWizard } from './TabularImportWizard';
import { useImportWizardStore } from './import-wizard-store';

export function ImportWizardHost() {
  const request = useImportWizardStore((s) => s.request);
  const tabularRequest = useImportWizardStore((s) => s.tabularRequest);
  const resolveCurrent = useImportWizardStore((s) => s.resolveCurrent);
  const resolveTabularCurrent = useImportWizardStore((s) => s.resolveTabularCurrent);

  if (request) {
    return (
      <ImportWizardModal
        key={request.id}
        requestId={request.id}
        initial={request.initial}
        onConfirm={(outcome) => resolveCurrent(outcome, request.id)}
        onCancel={() => resolveCurrent(null, request.id)}
        previewSequenceImport={(input) => platform().workspace.previewSequenceImport(input)}
      />
    );
  }

  if (tabularRequest) {
    return (
      <TabularImportWizard
        key={tabularRequest.id}
        entries={tabularRequest.entries}
        onConfirm={(entries) => resolveTabularCurrent(entries, tabularRequest.id)}
        onCancel={() => resolveTabularCurrent(null, tabularRequest.id)}
      />
    );
  }

  return null;
}
