import type { ElectronAPI } from './electron-api';
import type { ClientOptions } from './ipc-contract';
import type { AnyContractGroup, ClientOf, ForwardTarget } from './ipc/contract';
import { molecularCatalogContract } from './ipc/molecular-catalog.contract';
import { molecularDataContract } from './ipc/molecular-data.contract';
import { scientificDocumentsContract } from './ipc/scientific-documents.contract';
import { entityNavigationContract } from './ipc/entity-navigation.contract';
import { workTasksContract } from './ipc/work-tasks.contract';
import { scientificObjectsContract } from './ipc/scientific-objects.contract';
import { fileAssociationsContract } from './ipc/file-associations.contract';
import { dbContract } from './ipc/db.contract';
import { importReviewContract } from './ipc/import-review.contract';
import { entityDiscoveryContract } from './ipc/entity-discovery.contract';
import { entityReconcileContract } from './ipc/entity-reconcile.contract';
import { notebookContract } from './ipc/notebook.contract';
import { administrationContract } from './ipc/administration.contract';
import { pdfContract } from './ipc/pdf.contract';
import { dialogContract } from './ipc/dialog.contract';
import { remoteHostsContract } from './ipc/remote-hosts.contract';
import { looseSequenceFilesContract } from './ipc/loose-sequence-files.contract';
import { thirdPartyNoticesContract } from './ipc/third-party-notices.contract';
import { htmlViewerDocumentsContract } from './ipc/html-viewer-documents.contract';
import { tabularFilesContract } from './ipc/tabular-files.contract';
import { pathContract } from './ipc/path.contract';
import { trackViewCommandsContract } from './ipc/track-view-commands.contract';
import { sequenceDataLayersContract } from './ipc/sequence-data-layers.contract';
import { contactSourcesContract } from './ipc/contact-sources.contract';
import { comparisonSourcesContract } from './ipc/comparison-sources.contract';
import { shellContract } from './ipc/shell.contract';
import { clipboardContract } from './ipc/clipboard.contract';
import { googleSheetsContract } from './ipc/google-sheets.contract';
import { windowContract } from './ipc/window.contract';
import { startupContract } from './ipc/startup.contract';
import { agentCapabilitiesContract } from './ipc/agent-capabilities.contract';
import { agentAttachmentsContract } from './ipc/agent-attachments.contract';
import { conversationLedgerContract } from './ipc/conversation-ledger.contract';
import { keyringContract } from './ipc/keyring.contract';
import { genomeCredentialsContract } from './ipc/genome-credentials.contract';
import { computeContract } from './ipc/compute.contract';
import { configContract } from './ipc/config.contract';
import { internalFixturesContract } from './ipc/internal-fixtures.contract';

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
    tabularFiles: mount(tabularFilesContract, (api) => api.tabularFiles),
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
