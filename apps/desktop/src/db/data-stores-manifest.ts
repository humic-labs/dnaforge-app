export const DATA_STORE_CLASSIFICATIONS = [
  'AUTHORITATIVE',
  'PROJECTION',
  'CACHE',
  'STUB_UNUSED',
] as const;

export type DataStoreClassification = (typeof DATA_STORE_CLASSIFICATIONS)[number];

export interface DataStoreManifestEntry {
  id: string;
  label: string;
  kind: 'sqlite-table' | 'workspace-file' | 'waypoint-directory' | 'retired-sqlite-table';
  classification: DataStoreClassification;
  sourceOfTruth: string;
  rebuildPath: string;
  notes?: string;
}

export interface SqliteTableDataStoreEntry extends DataStoreManifestEntry {
  kind: 'sqlite-table';
  table: string;
}

function sqliteTableIdentity<Table extends string, Label extends string>(
  table: Table,
  label: Label
) {
  return { id: `sqlite.${table}`, label, kind: 'sqlite-table', table } as const;
}

export const SQLITE_TABLE_DATA_STORES = {
  notebook_reference_projections: {
    ...sqliteTableIdentity(
      'notebook_reference_projections',
      'Notebook link projection generations'
    ),
    classification: 'PROJECTION',
    sourceOfTruth: 'The exact canonical notebook source document and its reference occurrence IDs.',
    rebuildPath: 'Re-ingest the canonical notebook through its native projection owner.',
  },
  saved_entity_row_versions: {
    ...sqliteTableIdentity('saved_entity_row_versions', 'Saved SQLite entity versions'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Immutable row values retained in the same transaction as their source.',
    rebuildPath: 'Recover an exact saved version from the desktop database or a retained profile backup.',
  },
  notebook_saved_reference_retention: {
    ...sqliteTableIdentity(
      'notebook_saved_reference_retention',
      'Saved reference retention for notebook links'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Verified notebook references and saved records that predate usage tracking.',
    rebuildPath: 'Restore with the desktop database to preserve offline notebooks and undo history.',
  },
  notebook_reference_occurrences: {
    ...sqliteTableIdentity('notebook_reference_occurrences', 'Saved notebook link occurrences'),
    classification: 'PROJECTION',
    sourceOfTruth: 'Reference nodes in the generation recorded by notebook_reference_projections.',
    rebuildPath: 'Re-ingest the canonical notebook through its native projection owner.',
  },
  administration_actions: {
    ...sqliteTableIdentity('administration_actions', 'Retained native administration actions'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Native prepared identities, revisions, originating authority and actual outcomes.',
    rebuildPath:
      'Past human decisions and uncertain external effects cannot be reconstructed. Preserve this table and inspect existing actions before any retry.',
  },
  administration_preferences: {
    ...sqliteTableIdentity('administration_preferences', 'Native device preferences'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The native administration settings owner.',
    rebuildPath:
      'Adopt existing compatible preferences once; accepted native preferences require explicit user or authorized agent changes.',
  },

  scientific_work_commands: {
    ...sqliteTableIdentity('scientific_work_commands', 'Prepared project task commands'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The originating actor, exact accepted submission inputs and notebook placement receipts recorded by the native task owner.',
    rebuildPath:
      'Restore the originating profile backup to recover prepared and interrupted requests. Accepted task documents live in scientific revision history.',
  },
  scientific_work_consent: {
    ...sqliteTableIdentity('scientific_work_consent', 'Local reminder preferences'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The selected local profile’s explicit delivery choices for this project.',
    rebuildPath: 'Restore the profile backup or ask the recipient to choose their channels again.',
  },
  scientific_work_dispatch: {
    ...sqliteTableIdentity('scientific_work_dispatch', 'Local reminder dispatch authority'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The originating installation, authority epoch and durable transfer fence accepted by the native scheduler.',
    rebuildPath: 'Recover the original authority and transfer receipt before resuming delivery.',
  },
  scientific_work_effects: {
    ...sqliteTableIdentity('scientific_work_effects', 'Local reminder inbox and delivery ledger'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The native scheduler’s materialized occurrences, user inbox decisions and recorded notification attempts.',
    rebuildPath:
      'Restore the profile backup. An uncertain delivery remains uncertain until the original receipt is available.',
  },
  scientific_work_reminder_receipts: {
    ...sqliteTableIdentity('scientific_work_reminder_receipts', 'Reminder request receipts'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The native command owner’s scoped decisions and saved acknowledgments for retryable local or hosted commands.',
    rebuildPath:
      'Restore the profile backup and recover interrupted commands using their original request identity.',
  },
  scientific_work_rules: {
    ...sqliteTableIdentity('scientific_work_rules', 'Local task reminder rules'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The local recipient’s chosen timing, channels and retained scheduling position.',
    rebuildPath: 'Restore the profile backup or explicitly configure a new reminder rule.',
  },
  scientific_workspace_identities: {
    ...sqliteTableIdentity(
      'scientific_workspace_identities',
      'Stable scientific workspace identity'
    ),
    id: 'sqlite.scientific-workspace-identities',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The logical scientific namespace and confirmed cloud binding accepted by the native workspace owner.',
    rebuildPath:
      'Restore the original identity from a verified complete scientific history; never derive it from a new local path or numeric workspace id.',
  },
  retained_file_publication_witnesses:{
    ...sqliteTableIdentity(
      'retained_file_publication_witnesses',
      'Native file publication identity'
    ),
    id: 'sqlite.retained-file-publication-witnesses',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:'The physical file identity sampled before its atomic publication.',
    rebuildPath:'Restore with the SQLite library that owns the prepared revision.',
  },
  retained_file_source_revisions: {
    ...sqliteTableIdentity(
      'retained_file_source_revisions',
      'Saved file and package source revisions'
    ),
    id: 'sqlite.retained-file-source-revisions',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Immutable, stable-identity manifests of the retained source blobs.',
    rebuildPath: 'Restore the desktop database and its retained-file-blobs directory together.',
  },
  scientific_revision_records: {
    ...sqliteTableIdentity(
      'scientific_revision_records',
      'Accepted scientific revisions and receipts'
    ),
    id: 'sqlite.scientific-revision-records',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Immutable canonical revision records accepted by the scientific command service.',
    rebuildPath:
      'Restore a verified canonical workspace history; current files alone cannot reconstruct accepted history.',
  },
  scientific_revision_refs: {
    ...sqliteTableIdentity('scientific_revision_refs', 'Accepted scientific workspace pointers'),
    id: 'sqlite.scientific-revision-refs',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The accepted workspace pointer committed with its revision records and receipt.',
    rebuildPath:
      'Restore from a verified accepted-history export; never infer acceptance from a filesystem save.',
  },
  scientific_revision_blobs: {
    ...sqliteTableIdentity('scientific_revision_blobs', 'Immutable scientific payload bytes'),
    id: 'sqlite.scientific-revision-blobs',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Exact hash-verified payload bytes retained for current and historical scientific revisions.',
    rebuildPath:
      'Restore matching verified blobs from an accepted-history export; current files may have newer working edits.',
  },
  scientific_materialization_jobs: {
    ...sqliteTableIdentity(
      'scientific_materialization_jobs',
      'Accepted scientific file completion'
    ),
    id: 'sqlite.scientific-materialization-jobs',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The durable file completion manifest committed in the scientific acceptance transaction.',
    rebuildPath:
      'Resume the exact retained manifest against its accepted version and expected file digests.',
  },
  graph_nodes: {
    ...sqliteTableIdentity('graph_nodes', 'Adjacency graph nodes'),
    classification: 'STUB_UNUSED',
    sourceOfTruth: 'No current producer; retained as an unused schema stub.',
    rebuildPath: 'No rebuild path; the current adjacency graph is held in the feature state.',
  },
  graph_edges: {
    ...sqliteTableIdentity('graph_edges', 'Adjacency graph edges'),
    classification: 'STUB_UNUSED',
    sourceOfTruth: 'No current producer; retained as an unused schema stub.',
    rebuildPath: 'No rebuild path; the current adjacency graph is held in the feature state.',
  },
  entity_projection_sources: {
    ...sqliteTableIdentity(
      'entity_projection_sources',
      'File and application synchronization bases'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The retained local receipt of equal canonical file and application content.',
    rebuildPath:
      'A past base cannot be reconstructed from divergent current versions. Matching current file/application content establishes a new base; a mismatch without a retained base remains a conflict.',
    notes:
      'Never infer this base from timestamps or repurpose the catalog SHA256 content hash. Loss of the base cannot choose a winner.',
  },
  settings: {
    ...sqliteTableIdentity('settings', 'Desktop settings'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The settings row itself.',
    rebuildPath: 'No automatic rebuild; values are user/app preferences.',
  },
  remote_endpoint_profiles: {
    ...sqliteTableIdentity('remote_endpoint_profiles', 'Remote endpoint profiles'),
    id: 'sqlite.remote-endpoint-profiles',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local record of a successfully authenticated OpenSSH endpoint.',
    rebuildPath: 'Reconnect with the same SSH target; remote scientific files remain untouched.',
    notes: 'Contains no credentials, session tokens, tunnel URLs, or SSH command arguments.',
  },
  workspaces: {
    ...sqliteTableIdentity('workspaces', 'Known project registry'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local desktop project registry row.',
    rebuildPath: 'User re-selects/reopens projects; project contents remain filesystem data.',
  },
  workspace_sync_device: {
    ...sqliteTableIdentity('workspace_sync_device', 'Desktop sync device identity'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local install device id row.',
    rebuildPath: 'Generate a new device id only if the local database is recreated.',
    notes: 'Contains no account token; it only gives queue locks a stable per-install owner.',
  },
  workspace_sync_bindings: {
    ...sqliteTableIdentity('workspace_sync_bindings', 'Desktop sync project bindings'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local decision to bind a managed workspace to a cloud workspace.',
    rebuildPath:
      'Reclaim through the desktop-sync project claim API using the managed project UUID and signed-in account.',
  },
  workspace_sync_queue: {
    ...sqliteTableIdentity('workspace_sync_queue', 'Desktop sync durable queue'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local outbox row created by the main-process sync engine.',
    rebuildPath:
      'Recompute pending upload work from managed git HEAD and the latest acknowledged binding state.',
  },
  workspace_sync_renderer_deliveries: {
    ...sqliteTableIdentity(
      'workspace_sync_renderer_deliveries',
      'Committed workspace screen deliveries'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Exact replay instructions committed with the applied remote version.',
    rebuildPath:
      'Replay the retained notice through the workspace renderer publisher; settle only its matching acknowledgement.',
    notes:
      'Unfinished delivery blocks upload and workspace replacement. Never clear it with ordinary queue errors.',
  },
  workspace_sync_upload_snapshots: {
    ...sqliteTableIdentity(
      'workspace_sync_upload_snapshots',
      'Desktop sync immutable upload snapshots'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The exact serialized bundle captured for a durable upload queue job and its idempotency key.',
    rebuildPath:
      'Do not reconstruct an existing job from mutable project bytes; fail that job and enqueue a fresh snapshot under a new idempotency key.',
    notes: 'Rows cascade away when their queue jobs reach terminal settlement.',
  },
  workspace_sync_versions: {
    ...sqliteTableIdentity('workspace_sync_versions', 'Desktop sync remote version cache'),
    classification: 'PROJECTION',
    sourceOfTruth: 'The desktop-sync web API and Supabase workspace_sync_version rows.',
    rebuildPath: 'Refresh latest/list state from the desktop-sync web API.',
  },
  workspace_sync_merge_conflicts: {
    ...sqliteTableIdentity(
      'workspace_sync_merge_conflicts',
      'Desktop sync unresolved merge conflicts '
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The local record of a reconciliation that could not compose: both input bundles and the chosen resolution live in its JSON columns.',
    rebuildPath:
      'No automatic rebuild. A lost row loses the per-item choice; the base, local, and remote versions remain recoverable from the sync version cache and the workspace.',
  },
  workspace_sync_restore_locks: {
    ...sqliteTableIdentity('workspace_sync_restore_locks', 'Desktop sync restore locks'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local restore operation currently mutating a managed workspace.',
    rebuildPath: 'Expired locks are reclaimed by the main-process sync engine on startup.',
  },
  org_registry_sync_state: {
    ...sqliteTableIdentity(
      'org_registry_sync_state',
      'Organization Registry synchronization cursor'
    ),
    id: 'sqlite.org-registry-sync-state',
    classification: 'CACHE',
    sourceOfTruth: 'The organization Registry event cursor returned by the desktop-sync API.',
    rebuildPath: 'Fetch a fresh authorized Registry snapshot and resume its event stream.',
    notes: 'Scoped by both organization and signed-in account to prevent cross-account disclosure.',
  },
  org_registry_cache: {
    ...sqliteTableIdentity('org_registry_cache', 'Organization Registry local cache'),
    id: 'sqlite.org-registry-cache',
    classification: 'CACHE',
    sourceOfTruth: 'The canonical organization Registry in Supabase.',
    rebuildPath: 'Replace atomically from an authorized snapshot, then replay subsequent events.',
    notes:
      'Project files remain authoritative for artifact contents; this cache holds organization identities and placements.',
  },
  org_registry_snapshot_transfer: {
    ...sqliteTableIdentity(
      'org_registry_snapshot_transfer',
      'Organization Registry snapshot transfer progress'
    ),
    id: 'sqlite.org-registry-snapshot-transfer',
    classification: 'CACHE',
    sourceOfTruth: 'The immutable, account-bound snapshot exported by the organization Registry.',
    rebuildPath:
      'Resume the same authorized export from the saved page, or start a fresh export after expiry.',
    notes: 'Incomplete transfers never replace the last complete Registry cache.',
  },
  org_registry_snapshot_record: {
    ...sqliteTableIdentity(
      'org_registry_snapshot_record',
      'Organization Registry staged snapshot records'
    ),
    id: 'sqlite.org-registry-snapshot-record',
    classification: 'CACHE',
    sourceOfTruth: 'The immutable, account-bound snapshot exported by the organization Registry.',
    rebuildPath:
      'Download the authorized export again; promote staging only after all records are durably saved.',
    notes: 'Staged records are scoped by both organization and signed-in account.',
  },
  org_registry_outbox: {
    ...sqliteTableIdentity('org_registry_outbox', 'Organization Registry durable mutation outbox'),
    id: 'sqlite.org-registry-outbox',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The exact local mutation intent and immutable mutation id captured before network delivery.',
    rebuildPath:
      'No automatic rebuild; replay the retained request under the same mutation id until acknowledged or conflicted.',
  },
  org_registry_mutation_receipts: {
    ...sqliteTableIdentity(
      'org_registry_mutation_receipts',
      'Organization Registry mutation acknowledgments'
    ),
    id: 'sqlite.org-registry-mutation-receipts',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The validated server response retained atomically with acknowledgment of the exact local request.',
    rebuildPath:
      'No snapshot rebuild; current Registry records cannot establish which local mutation was acknowledged.',
    notes: 'Reading a retained receipt still requires current account and organization access.',
  },
  org_registry_local_records: {
    ...sqliteTableIdentity(
      'org_registry_local_records',
      'Organization Registry local record enrollment'
    ),
    id: 'sqlite.org-registry-local-records',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The explicit Claim binding between the saved entity, its home project, signed-in account and organization.',
    rebuildPath:
      'No automatic rebuild from discovery or file location; enrollment and acknowledgment history must be retained.',
  },
  org_registry_record_publications: {
    ...sqliteTableIdentity(
      'org_registry_record_publications',
      'Organization Registry saved record publications'
    ),
    id: 'sqlite.org-registry-record-publications',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The ordered local publication intent, captured saved-content digest and exact mutation identity.',
    rebuildPath:
      'Resume retained publications in local event order; newer file contents cannot reconstruct an earlier saved intent.',
  },
  org_registry_record_resolutions: {
    ...sqliteTableIdentity(
      'org_registry_record_resolutions',
      'Organization Registry reviewed record resolutions'
    ),
    id: 'sqlite.org-registry-record-resolutions',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The approved conflict choice, reviewed versions and publication operation retained before changing saved content.',
    rebuildPath:
      'Resume the exact retained resolution; loss cannot infer approval or select a winner from current versions.',
  },
  org_registry_record_publication_supersessions: {
    ...sqliteTableIdentity(
      'org_registry_record_publication_supersessions',
      'Organization Registry superseded publications'
    ),
    id: 'sqlite.org-registry-record-publication-supersessions',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The durable association between an earlier publication and the reviewed resolution that superseded it.',
    rebuildPath:
      'No automatic rebuild from current content; retain these associations so superseded mutations are not delivered again.',
  },
  org_registry_conflicts: {
    ...sqliteTableIdentity('org_registry_conflicts', 'Organization Registry unresolved conflicts'),
    id: 'sqlite.org-registry-conflicts',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The exact rejected local mutation plus the server conflict response.',
    rebuildPath:
      'No automatic rebuild; a user must discard or rebase the local intent against current Registry state.',
  },
  hosted_contribution_local_declines: {
    ...sqliteTableIdentity(
      'hosted_contribution_local_declines',
      'Research Contribution Not-now receipts'
    ),
    id: 'sqlite.hosted-contribution-local-declines',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The explicit local Not-now receipt recorded by Electron main.',
    rebuildPath: 'No automatic rebuild; loss causes the current chooser to be shown again.',
    notes:
      'Local only. Stores a SHA-256 account-subject hash and exact policy/legal bindings; it grants no Hosted AI authority.',
  },
  agent_state_capsules: {
    ...sqliteTableIdentity('agent_state_capsules', 'Hosted Codex AgentStateCapsules'),
    id: 'sqlite.agent-state-capsules',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The machine-generated capsule chain Electron main writes at each safe continuation point.',
    rebuildPath:
      'No automatic rebuild. Losing the chain forces the affected run into explicit reconciliation rather than a guessed resume.',
    notes:
      'Local only. Activation is two-stage and chained by digest, so a partial write can never become the state a turn resumes from.',
  },
  indexed_files: {
    ...sqliteTableIdentity('indexed_files', 'Project file index'),
    classification: 'CACHE',
    sourceOfTruth: 'Workspace filesystem files.',
    rebuildPath: 'Re-scan project folders and refresh file metadata.',
  },
  sequences: {
    ...sqliteTableIdentity('sequences', 'Sequence FK index'),
    classification: 'PROJECTION',
    sourceOfTruth:
      'Workspace sequence files (.gb/.fasta). The sequence column is not populated in production.',
    rebuildPath:
      'Lazy recreation via ensureSequenceIdentity() when a sequence file is opened or bound.',
    notes: 'Exists to give primer_bindings a stable local FK target, not to store bases.',
  },
  pages: {
    ...sqliteTableIdentity('pages', 'Notebook pages'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Mixed store: published notebooks project the canonical <Name>/<Name>.md document and .forge/blocks payloads; database-only pages retain durable user content until a package is successfully written.',
    rebuildPath:
      'reconcileWorkspaceEntities() recreates supported published notebooks from validated packages. Database-only or failed-publication content cannot be reconstructed solely from project files and must be preserved.',
    notes:
      'Notebook creation keeps the durable page open when package writing fails. A published .forge/notebook.json is versioned identity/package metadata only; it must not contain TipTap content or declare SQLite authority.',
  },
  conversations: {
    ...sqliteTableIdentity('conversations', 'AI conversations'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local conversation row.',
    rebuildPath: 'No automatic rebuild.',
  },
  chat_composer_drafts: {
    ...sqliteTableIdentity('chat_composer_drafts', 'Unsent conversation drafts'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The editable text, attachments and references saved by the desktop composer.',
    rebuildPath: 'Restore the conversation and its draft from the same desktop database backup.',
  },
  pending_native_chat_replies: {
    ...sqliteTableIdentity('pending_native_chat_replies', 'Pending native chat replies'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The provider-confirmed final reply held locally until its chat turn settles.',
    rebuildPath: 'Restore the session, turn and pending reply from the same desktop database backup.',
  },
  chat_message_queue: {
    ...sqliteTableIdentity('chat_message_queue', 'Waiting chat follow-ups'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The submitted follow-up and its captured route, held until the user message is committed.',
    rebuildPath: 'Restore the queue and message history together from the same desktop database backup.',
  },
  messages: {
    ...sqliteTableIdentity('messages', 'AI messages'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local message row.',
    rebuildPath: 'No automatic rebuild.',
  },
  entity_references: {
    ...sqliteTableIdentity('entity_references', 'Chat entity references'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local entity reference row created by user/AI actions.',
    rebuildPath: 'No automatic rebuild.',
  },
  entity_reference_revisions: {
    ...sqliteTableIdentity('entity_reference_revisions', 'Entity reference revision history'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local revision row.',
    rebuildPath: 'No automatic rebuild.',
  },
  message_references: {
    ...sqliteTableIdentity('message_references', 'Message/reference join rows'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local join row linking messages to entity references.',
    rebuildPath: 'No automatic rebuild.',
  },
  message_attachments: {
    ...sqliteTableIdentity('message_attachments', 'Message attachment manifests'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The immutable hash manifest joined to the local user message.',
    rebuildPath: 'No automatic rebuild; snapshot bytes are stored in agent-attachments.',
  },
  primers: {
    ...sqliteTableIdentity('primers', 'Primer library'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Transitional mixed store: imported/historical rows remain authoritative; rows whose origin_details.authority is primer_artifact are compatibility projections of project *.primer.json files.',
    rebuildPath:
      'reconcileWorkspaceRoot() discovers primer artifacts and rebuilds artifact-backed rows; imported/historical rows have no automatic rebuild.',
    notes:
      'New drag-selection primer creation is file-authoritative as of . Full legacy migration remains separate work.',
  },
  primer_bindings: {
    ...sqliteTableIdentity('primer_bindings', 'Primer binding placements'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Transitional mixed store: legacy bindings remain authoritative; bindings for artifact-backed primers project typed binds_to_sequence relationships from project *.primer.json files.',
    rebuildPath:
      'reconcileWorkspaceRoot() discovers primer artifacts and rebuilds artifact-backed relationship rows; legacy bindings have no automatic rebuild.',
    notes: 'Primer bindings are relationships to sequence identities, never sequence annotations.',
  },
  catalog_entities: {
    ...sqliteTableIdentity('catalog_entities', 'Project catalog identities and projected records'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Mixed store: native .forge/catalog.json records and recognized files supply projected content; retained local identities, legacy metadata, and database-only catalog records belong to this table.',
    rebuildPath:
      'Workspace reconciliation recreates supported file/native records. There is no integrated automatic recovery for all local catalog identities and legacy metadata.',
    notes:
      'rebuildWorkspaceCatalogProjection() is a separately tested JSONL replay helper with no production caller; it is not the catalog startup recovery path.',
  },
  catalog_entity_name_fts: {
    ...sqliteTableIdentity('catalog_entity_name_fts', 'Catalog name trigram search index'),
    classification: 'CACHE',
    sourceOfTruth: 'Retained catalog_entities names and row identities.',
    rebuildPath:
      'createCatalogNameSearchIndex() rebuilds this derived trigram index from catalog_entities when absent or incomplete.',
    notes:
      'SQLite maintains this table as part of catalog_entity_name_fts; it has no independent authority.',
  },
  catalog_entity_name_fts_config: {
    ...sqliteTableIdentity(
      'catalog_entity_name_fts_config',
      'Catalog name search index configuration'
    ),
    classification: 'CACHE',
    sourceOfTruth: 'Retained catalog_entities names and row identities.',
    rebuildPath:
      'createCatalogNameSearchIndex() rebuilds this derived trigram index from catalog_entities when absent or incomplete.',
    notes:
      'SQLite maintains this table as part of catalog_entity_name_fts; it has no independent authority.',
  },
  catalog_entity_name_fts_data: {
    ...sqliteTableIdentity('catalog_entity_name_fts_data', 'Catalog name search index data'),
    classification: 'CACHE',
    sourceOfTruth: 'Retained catalog_entities names and row identities.',
    rebuildPath:
      'createCatalogNameSearchIndex() rebuilds this derived trigram index from catalog_entities when absent or incomplete.',
    notes:
      'SQLite maintains this table as part of catalog_entity_name_fts; it has no independent authority.',
  },
  catalog_entity_name_fts_docsize: {
    ...sqliteTableIdentity(
      'catalog_entity_name_fts_docsize',
      'Catalog name search index document sizes'
    ),
    classification: 'CACHE',
    sourceOfTruth: 'Retained catalog_entities names and row identities.',
    rebuildPath:
      'createCatalogNameSearchIndex() rebuilds this derived trigram index from catalog_entities when absent or incomplete.',
    notes:
      'SQLite maintains this table as part of catalog_entity_name_fts; it has no independent authority.',
  },
  catalog_entity_name_fts_idx: {
    ...sqliteTableIdentity(
      'catalog_entity_name_fts_idx',
      'Catalog name search index segment index'
    ),
    classification: 'CACHE',
    sourceOfTruth: 'Retained catalog_entities names and row identities.',
    rebuildPath:
      'createCatalogNameSearchIndex() rebuilds this derived trigram index from catalog_entities when absent or incomplete.',
    notes:
      'SQLite maintains this table as part of catalog_entity_name_fts; it has no independent authority.',
  },
  catalog_entity_files: {
    ...sqliteTableIdentity('catalog_entity_files', 'Project catalog current file bindings'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The retained local choice of current physical location and binding history. Project files and native manifests identify the portable artifacts at those locations.',
    rebuildPath:
      'Workspace scans can recreate supported current bindings; they cannot reproduce every historical or missing binding. Preserve current bindings when repairing Registry projections.',
    notes:
      'Project-memory files.jsonl may retain selected placements, but its replay helper is not wired into production recovery.',
  },
  catalog_provider_bindings: {
    ...sqliteTableIdentity(
      'catalog_provider_bindings',
      'Provider identity to catalog entity bindings'
    ),
    classification: 'PROJECTION',
    sourceOfTruth:
      'The `sourceIdentities` array on each entity in the project .forge/catalog.json manifest.',
    rebuildPath: 'reconcileNativeWorkspaceManifest() replays sourceIdentities into this table.',
    notes:
      'Deliberately NOT in the per-run .dnaforge/migration store, which normal unlock deletes.',
  },
  catalog_workspace_placements: {
    ...sqliteTableIdentity(
      'catalog_workspace_placements',
      'Project catalog virtual placements projection'
    ),
    classification: 'PROJECTION',
    sourceOfTruth:
      'The catalog-record placement on each entity in the project .forge/catalog.json v2 manifest.',
    rebuildPath:
      'reconcileNativeWorkspaceManifest() replays catalog-record placements into this table.',
    notes:
      'The normalized sibling name is derived from the portable display name; the project record supplies local ownership.',
  },
  native_catalog_publication_outbox: {
    ...sqliteTableIdentity(
      'native_catalog_publication_outbox',
      'Pending native catalog publication'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The operation registered in the same transaction as the local record edit.',
    rebuildPath:
      'Resume manifest publication for the durable operation before accepting another edit.',
  },
  meaningful_activity_pending: {
    ...sqliteTableIdentity('meaningful_activity_pending', 'Pending meaningful activity receipts'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The content-free qualifying-action receipt committed before delayed identity binding.',
    rebuildPath:
      'No automatic rebuild; bind only by same-session proof or an explicit historical binding action.',
    notes:
      'Contains bounded action facts and no user content, path, name, object id, or provider payload.',
  },
  analytics_event_outbox: {
    ...sqliteTableIdentity('analytics_event_outbox', 'Pending operational analytics events'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'A content-free terminal receipt or disposition record registered by the main process.',
    rebuildPath:
      'Benchling terminal events are recovered from immutable project migration receipts; AI events are committed with their terminal source.',
    notes:
      'Local recovery references never enter PostHog. Event properties are scalar and registry-bounded.',
  },
  catalog_entity_links: {
    ...sqliteTableIdentity('catalog_entity_links', 'Project catalog relationships'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Mixed store: native manifests and typed file relationships supply supported projections; remaining locally recorded catalog links belong to this table.',
    rebuildPath:
      'Reconcile supported native/file relationships. No integrated full recovery exists for legacy links; project-memory JSONL replay is a separate helper.',
  },
  catalog_entity_events: {
    ...sqliteTableIdentity('catalog_entity_events', 'Project catalog event history'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Local catalog event rows. Some artifact operations also record portable events in project-memory events.jsonl; this is not a complete mirror of the table.',
    rebuildPath:
      'No integrated full recovery. The separate JSONL helper recreates exported events with replay identities, not the original complete event table.',
  },
  lims_schema: {
    ...sqliteTableIdentity('lims_schema', 'LIMS schema definitions'),
    classification: 'PROJECTION',
    sourceOfTruth:
      'Built-in schema data, immutable schema snapshots embedded in file/native records, and retained lims_audit schema events for local schema edits.',
    rebuildPath:
      'Seed built-ins and reconcile exact file/native schema snapshots; verified audit replay is a separate recovery primitive.',
    notes:
      'File reconstruction must retain its exact revision and reject identity collisions; recovery must not overwrite unrelated current schema definitions.',
  },
  lims_schema_revision: {
    ...sqliteTableIdentity('lims_schema_revision', 'LIMS immutable schema revisions'),
    classification: 'PROJECTION',
    sourceOfTruth:
      'Immutable schema snapshots from authoritative artifacts/native manifests or retained lims_audit schema events.',
    rebuildPath:
      'Materialize a missing exact revision during record reconciliation or verified audit recovery; existing revision identities are immutable.',
  },
  lims_entity: {
    ...sqliteTableIdentity('lims_entity', 'LIMS entities'),
    classification: 'PROJECTION',
    sourceOfTruth:
      'Per representation: managed sequence packages, generic *.entity.json files, notebook packages, and native catalog records supply content; audit-only local records derive state from lims_audit. Current catalog bindings supply runtime file locations.',
    rebuildPath:
      'Reconcile authoritative project records. Runtime audit repair verifies history and hydrates only a missing entity, resolving current locations without replacing unrelated projections.',
    notes:
      'Local Registry lifecycle overlays remain in history where the representation does not store them on disk. Historical absolute paths are not authority for current file locations.',
  },
  lims_link: {
    ...sqliteTableIdentity('lims_link', 'LIMS entity links'),
    classification: 'PROJECTION',
    sourceOfTruth:
      'Typed artifact/native relationships for file-backed records; lims_audit link events for local audit-only relationships.',
    rebuildPath:
      'Reconcile supported relationship projections or perform verified audit recovery; preserve endpoint identities and existing unrelated links.',
  },
  lims_audit: {
    ...sqliteTableIdentity('lims_audit', 'LIMS audit log'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The append-only local Registry event history and state for audit-only records. File-backed content and current runtime locations retain their separate authorities.',
    rebuildPath:
      'No history reconstruction from projections. Preserve event envelopes and hashes; verify retained history before applying audit recovery.',
  },
  lims_event_sequence: {
    ...sqliteTableIdentity('lims_event_sequence', 'LIMS event sequence allocator'),
    classification: 'PROJECTION',
    sourceOfTruth: 'lims_audit.event_seq high-water mark.',
    rebuildPath: 'Initialized from MAX(lims_audit.event_seq)+1 by schema migration/runtime guard.',
  },
  lims_id_scheme: {
    ...sqliteTableIdentity('lims_id_scheme', 'LIMS registry ID schemes'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The per-entity-kind registry ID prefix/pad/sequence config row.',
    rebuildPath:
      'No automatic rebuild in slice 1; defaults are re-seeded lazily and registry_id values persist on lims_entity.',
    notes: 'Agent-configurable : prefix, pad width, next sequence, enabled per kind.',
  },
  lims_safety_quarantine: {
    ...sqliteTableIdentity('lims_safety_quarantine', 'Legacy LIMS safety quarantine receipt'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The durable result of the schema-v26 legacy restore safety audit.',
    rebuildPath:
      'No automatic rebuild; preserve the receipt until a reviewed repair explicitly resolves it.',
  },
  lims_safety_legacy_scan_candidates: {
    ...sqliteTableIdentity(
      'lims_safety_legacy_scan_candidates',
      'Legacy LIMS safety scan candidates'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The schema-v26 migration snapshot plus project IDs retained in historical LIMS audit data.',
    rebuildPath:
      'Reconcile each candidate against retained project restore/share evidence; unresolved rows stay fail-closed.',
  },
  lims_safety_legacy_scan_state: {
    ...sqliteTableIdentity(
      'lims_safety_legacy_scan_state',
      'Legacy LIMS safety scan completion receipt'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The durable completion state of the one-time schema-v26 legacy safety audit.',
    rebuildPath:
      'No automatic rebuild; a missing or pending receipt requires the fail-closed reconciliation pass.',
  },
  agent_sessions: {
    ...sqliteTableIdentity('agent_sessions', 'Agent session ledger'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local agent session row.',
    rebuildPath: 'No automatic rebuild.',
  },
  agent_provider_session_bindings: {
    ...sqliteTableIdentity('agent_provider_session_bindings', 'Imported provider session bindings'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The explicit local binding between a DNAForge conversation and provider session.',
    rebuildPath: 'Re-import the provider session after verifying the active provider account.',
  },
  conversation_lineage: {
    ...sqliteTableIdentity('conversation_lineage', 'Conversation fork lineage'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The immutable parent relation written when a DNAForge conversation is forked.',
    rebuildPath: 'No automatic rebuild.',
  },
  agent_capability_invocations: {
    ...sqliteTableIdentity('agent_capability_invocations', 'Agent capability invocation receipts'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The main-validated capability selected for an exact durable chat turn.',
    rebuildPath: 'No automatic rebuild.',
  },
  agent_structured_outputs: {
    ...sqliteTableIdentity('agent_structured_outputs', 'Validated structured agent outputs'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The exact provider result, schema, validation status, and content identity.',
    rebuildPath: 'No automatic rebuild.',
  },
  agent_trace_events: {
    ...sqliteTableIdentity('agent_trace_events', 'Agent trace events'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local trace event row.',
    rebuildPath: 'No automatic rebuild.',
  },
  agent_output_artifacts: {
    ...sqliteTableIdentity('agent_output_artifacts', 'Agent output artifact ledger'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The local artifact-attribution row. File bytes live at the recorded path.',
    rebuildPath: 'No automatic rebuild of attribution rows.',
  },
  molecular_catalog_molecules: {
    ...sqliteTableIdentity('molecular_catalog_molecules', 'Full typed encoded molecule identities'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Atomic native molecular catalog registration.',
    rebuildPath:
      'Preserve catalog backup; imports and verified compute runs may be registered again from their original coordinates.',
  },
  molecular_catalog_coordinates: {
    ...sqliteTableIdentity('molecular_catalog_coordinates', 'Immutable original coordinate bytes'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Atomic native molecular catalog registration.',
    rebuildPath:
      'Preserve catalog backup; imports and verified compute runs may be registered again from their original coordinates.',
  },
  molecular_catalog_observations: {
    ...sqliteTableIdentity(
      'molecular_catalog_observations',
      'Structure import and prediction run observations'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Atomic native molecular catalog registration.',
    rebuildPath:
      'Preserve catalog backup; imports and verified compute runs may be registered again from their original coordinates.',
  },
  molecular_catalog_prediction_requests: {
    ...sqliteTableIdentity(
      'molecular_catalog_prediction_requests',
      'Immutable complete prediction request receipts'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Verified client and provider request receipts retained atomically by the native molecular catalog.',
    rebuildPath:
      'Preserve catalog backup and original verified request receipts; missing provider defaults cannot be reconstructed from coordinates.',
  },
  molecular_catalog_chains: {
    ...sqliteTableIdentity('molecular_catalog_chains', 'Versioned native chain inventories'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Atomic native molecular catalog registration.',
    rebuildPath:
      'Preserve catalog backup; imports and verified compute runs may be registered again from their original coordinates.',
  },
  molecular_catalog_mappings: {
    ...sqliteTableIdentity(
      'molecular_catalog_mappings',
      'Versioned molecule to coordinate mappings'
    ),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'Atomic native molecular catalog registration.',
    rebuildPath:
      'Preserve catalog backup; imports and verified compute runs may be registered again from their original coordinates.',
  },
  compute_jobs: {
    ...sqliteTableIdentity('compute_jobs', 'Compute jobs on hosted providers '),
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The local intent-before-submit row for a job sent to a user-connected compute provider; the provider holds the job itself.',
    rebuildPath:
      'Non-terminal rows are re-polled on startup. A lost row cannot be rebuilt from the provider automatically; the job remains visible in the provider UI.',
  },
  chat_turns: {
    ...sqliteTableIdentity('chat_turns', 'Chat turn route attribution'),
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The immutable local chat-turn route snapshot row.',
    rebuildPath: 'No automatic rebuild.',
  },
} as const satisfies Record<string, SqliteTableDataStoreEntry>;

export const NON_SQLITE_DATA_STORES = {
  retained_file_blobs: {
    id:'desktop.retained-file-blobs',label:'Retained file contents',kind:'waypoint-directory',classification:'AUTHORITATIVE',
    sourceOfTruth:'Verified content-addressed bytes for saved file and package revisions.',
    rebuildPath:'Restore retained-file-blobs alongside its desktop library database.',
  },
  workspace_sequence_packages: {
    id: 'workspace.sequence-packages',
    label: 'Managed project sequence packages',
    kind: 'workspace-file',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The validated sequence-package marker, its immutable schema snapshot, primary sequence bytes, and declared managed members.',
    rebuildPath:
      'Sequence-package reconciliation recreates its catalog and Registry projections; current catalog bindings locate the owned package on this installation.',
  },
  workspace_native_catalog: {
    id: 'workspace.native-catalog',
    label: 'Portable native project catalog',
    kind: 'workspace-file',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: 'The validated project .forge/catalog.json manifest.',
    rebuildPath:
      'reconcileNativeCatalogRecordsFromFile() verifies the observed file digest and reconstructs native record/sequence placements, schemas, and relationships transactionally.',
  },
  workspace_entity_artifacts: {
    id: 'workspace.entity-artifacts',
    label: 'Generic project record artifacts',
    kind: 'workspace-file',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: '*.entity.json files owned by real projects.',
    rebuildPath:
      'reconcileWorkspaceEntities() uses the generic entity adapter to reconstruct Registry record content and typed relationships.',
  },
  workspace_notebook_packages: {
    id: 'workspace.notebook-packages',
    label: 'Project notebook packages',
    kind: 'workspace-file',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'The package Markdown document and referenced .forge/blocks payloads; .forge/notebook.json carries portable identity and package metadata.',
    rebuildPath:
      'Notebook reconciliation recreates pages content and refreshes owned Registry name/path metadata while retaining Registry lifecycle state.',
  },
  workspace_sequence_files: {
    id: 'workspace.sequence-files',
    label: 'Project sequence files',
    kind: 'workspace-file',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: '.gb/.fasta files in git-tracked projects.',
    rebuildPath: 'Not rebuilt from SQLite; SQLite indexes are derived from these files.',
  },
  workspace_primer_artifacts: {
    id: 'workspace.primer-artifacts',
    label: 'Project primer artifacts',
    kind: 'workspace-file',
    classification: 'AUTHORITATIVE',
    sourceOfTruth: '*.primer.json files selected inside git-tracked projects.',
    rebuildPath:
      'Not rebuilt from SQLite; reconcileWorkspaceRoot() discovers and projects each artifact into LIMS, primers, and primer_bindings.',
    notes:
      'dnaforge.primer/v1 records metadata, registry identity, and typed binds_to_sequence relationships without modifying the target sequence file.',
  },
  project_memory_jsonl: {
    id: 'waypoint.project-memory-jsonl',
    label: 'Project memory JSONL',
    kind: 'waypoint-directory',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Portable receipts written by participating artifact operations to .waypoint/project-memory/*.jsonl.',
    rebuildPath:
      'Preserve these receipts. rebuildWorkspaceCatalogProjection() is an explicitly invoked, tested replay helper with no production startup/recovery integration.',
    notes:
      'This is not a complete catalog mirror and does not replace native manifests, authoritative files, or retained local current bindings.',
  },
  agent_attachment_snapshots: {
    id: 'waypoint.agent-attachment-snapshots',
    label: 'Immutable AI attachment snapshots',
    kind: 'waypoint-directory',
    classification: 'AUTHORITATIVE',
    sourceOfTruth:
      'Content-addressed bytes under the desktop userData agent-attachments directory.',
    rebuildPath: 'Reattach the original file if the immutable snapshot is lost.',
  },
  retired_features_table: {
    id: 'sqlite.features.retired',
    label: 'Retired features table',
    kind: 'retired-sqlite-table',
    classification: 'STUB_UNUSED',
    sourceOfTruth: 'None. GenBank/FASTA annotations are parsed from project sequence files.',
    rebuildPath: 'No rebuild. Schema v8 drops the writer-less table.',
    notes: 'Retired by  because it had SELECT helpers but zero production writers.',
  },
} as const satisfies Record<string, DataStoreManifestEntry>;
