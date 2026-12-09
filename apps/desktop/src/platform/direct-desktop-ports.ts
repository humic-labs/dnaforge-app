import type { ElectronAPI } from '../preload/index.d';
import type { ClientOptions } from '../shared/ipc-contract';
import type { AnyContractGroup, ClientOf, ForwardTarget } from '../shared/ipc/contract';
import { molecularCatalogContract } from '../shared/ipc/molecular-catalog.contract';
import { molecularDataContract } from '../shared/ipc/molecular-data.contract';
import { scientificDocumentsContract } from '../shared/ipc/scientific-documents.contract';
import { entityNavigationContract } from '../shared/ipc/entity-navigation.contract';
import { workTasksContract } from '../shared/ipc/work-tasks.contract';
import { scientificObjectsContract } from '../shared/ipc/scientific-objects.contract';
import { fileAssociationsContract } from '../shared/ipc/file-associations.contract';
import { dbContract } from '../shared/ipc/db.contract';
import { importReviewContract } from '../shared/ipc/import-review.contract';
import { entityDiscoveryContract } from '../shared/ipc/entity-discovery.contract';
import { entityReconcileContract } from '../shared/ipc/entity-reconcile.contract';
import { notebookContract } from '../shared/ipc/notebook.contract';
import { administrationContract } from '../shared/ipc/administration.contract';
import { pdfContract } from '../shared/ipc/pdf.contract';
import { dialogContract } from '../shared/ipc/dialog.contract';
import { remoteHostsContract } from '../shared/ipc/remote-hosts.contract';
import { looseSequenceFilesContract } from '../shared/ipc/loose-sequence-files.contract';
import { thirdPartyNoticesContract } from '../shared/ipc/third-party-notices.contract';
import { htmlViewerDocumentsContract } from '../shared/ipc/html-viewer-documents.contract';
import { pathContract } from '../shared/ipc/path.contract';
import { trackViewCommandsContract } from '../shared/ipc/track-view-commands.contract';
import { sequenceDataLayersContract } from '../shared/ipc/sequence-data-layers.contract';
import { contactSourcesContract } from '../shared/ipc/contact-sources.contract';
import { comparisonSourcesContract } from '../shared/ipc/comparison-sources.contract';
import { shellContract } from '../shared/ipc/shell.contract';
import { clipboardContract } from '../shared/ipc/clipboard.contract';
import { googleSheetsContract } from '../shared/ipc/google-sheets.contract';
import { windowContract } from '../shared/ipc/window.contract';
import { startupContract } from '../shared/ipc/startup.contract';
import { agentCapabilitiesContract } from '../shared/ipc/agent-capabilities.contract';
import { agentAttachmentsContract } from '../shared/ipc/agent-attachments.contract';
import { conversationLedgerContract } from '../shared/ipc/conversation-ledger.contract';
import { keyringContract } from '../shared/ipc/keyring.contract';
import { genomeCredentialsContract } from '../shared/ipc/genome-credentials.contract';
import { computeContract } from '../shared/ipc/compute.contract';
import { configContract } from '../shared/ipc/config.contract';
import { internalFixturesContract } from '../shared/ipc/internal-fixtures.contract';

export function directDesktopPorts(
  mount: <C extends AnyContractGroup>(
    contract: C,
    target: (api: ElectronAPI) => ForwardTarget<C> | undefined,
    ...options: ClientOptions<C>
  ) => ClientOf<C>
) {
  return {
    molecularCatalog: mount(molecularCatalogContract, (api) => api.molecularCatalog),
    molecularData: mount(molecularDataContract, (api) => api.molecularData),
    scientificDocuments: mount(scientificDocumentsContract, (api) => api.scientificDocuments),
    entityNavigation: mount(entityNavigationContract, (api) => api.entityNavigation),
    workTasks: mount(workTasksContract, (api) => api.workTasks),
    scientificObjects: mount(scientificObjectsContract, (api) => api.scientificObjects),
    fileAssociations: mount(fileAssociationsContract, (api) => api.fileAssociations),
    db: mount(dbContract, (api) => api.db),
    importReview: mount(importReviewContract, (api) => api.importReview),
    entityDiscovery: mount(entityDiscoveryContract, (api) => api.entityDiscovery),
    entityReconcile: mount(entityReconcileContract, (api) => api.entityReconcile),
    notebook: mount(notebookContract, (api) => api.notebook),
    administration: mount(administrationContract, (api) => api.administration),
    pdf: mount(pdfContract, (api) => api.pdf),
    dialog: mount(dialogContract, (api) => api.dialog),
    remoteHosts: mount(remoteHostsContract, (api) => api.remoteHosts),
    looseSequenceFiles: mount(looseSequenceFilesContract, (api) => api.looseSequenceFiles),
    thirdPartyNotices: mount(thirdPartyNoticesContract, (api) => api.thirdPartyNotices),
    htmlViewerDocuments: mount(htmlViewerDocumentsContract, (api) => api.htmlViewerDocuments),
    path: mount(pathContract, (api) => api.path),
    trackViewCommands: mount(trackViewCommandsContract, (api) => api.trackViewCommands),
    sequenceDataLayers: mount(sequenceDataLayersContract, (api) => api.sequenceDataLayers),
    contactSources: mount(contactSourcesContract, (api) => api.contactSources),
    comparisonSources: mount(comparisonSourcesContract, (api) => api.comparisonSources),
    shell: mount(shellContract, (api) => api.shell),
    clipboard: mount(clipboardContract, (api) => api.clipboard),
    googleSheets: mount(googleSheetsContract, (api) => api.googleSheets),
    window: mount(windowContract, (api) => api.window),
    startup: mount(startupContract, (api) => api.startup),
    agentCapabilities: mount(agentCapabilitiesContract, (api) => api.agentCapabilities),
    agentAttachments: mount(agentAttachmentsContract, (api) => api.agentAttachments),
    conversationLedger: mount(conversationLedgerContract, (api) => api.conversationLedger),
    keyring: mount(keyringContract, (api) => api.keyring),
    genomeCredentials: mount(genomeCredentialsContract, (api) => api.genomeCredentials),
    compute: mount(computeContract, (api) => api.compute),
    config: mount(configContract, (api) => api.config),
    internalFixtures: mount(internalFixturesContract, (api) => api.internalFixtures),
  };
}
