import type Database from 'better-sqlite3';
import { canonicalPrimerProjectionSql } from './primer-authority-sql';

const guardedDatabases = new WeakSet<Database.Database>();
const activeRendererStatements = new WeakSet<Database.Database>();

const ENROLLED_PRIMER_REFUSAL =
  'This primer is registered with an organization. Keep its saved file in place and use Archive or Restore.';

const MAIN_ONLY_TABLES = [
  'compute_jobs',
  'agent_sessions',
  'agent_trace_events',
  'agent_output_artifacts',
] as const;

const PROTECTED_SETTINGS_EXACT_KEYS = [
  'database_last_writer',
  'terminal.profiles.v1',
  'local_indexed_track_authority.v1',
  'analytics_consent',
  'analytics_consent_version',
  'analytics_consent_basis',
  'beta_updates',
  'default_workspace_path',
] as const;

const PROTECTED_SETTINGS_GLOBS = [
  'workspace_sync_*',
  'download_open_*',
  'registry_source_*',
  'update_download_*',
  'update_install_*',
  'downloaded_update_*',
  'scientific_cloud_*',
  'scientific_missing_*',
  'original_default_project*',
] as const;

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1").get(name)
  );
}

function protectedSettingsKeyCondition(column: string): string {
  const exact = PROTECTED_SETTINGS_EXACT_KEYS.map((key) => `'${key}'`).join(',');
  const globs = PROTECTED_SETTINGS_GLOBS.map((pattern) => `${column} GLOB '${pattern}'`).join(' OR ');
  return `(${column} IN (${exact}) OR ${globs})`;
}

function enrolledPrimerCondition(idExpr: string): string {
  return `EXISTS(
    SELECT 1 FROM org_registry_local_records r
    LEFT JOIN lims_entity e ON e.id = r.entity_id
    WHERE r.entity_id = ${idExpr}
      AND (
        r.authority_kind = 'primer_artifact'
        OR (CASE WHEN json_valid(e.fields) THEN json_extract(e.fields, '$.artifact.schema') END) = 'dnaforge.primer'
      )
  )`;
}

export function installRendererEntitySqlGuard(db: Database.Database): void {
  if (guardedDatabases.has(db)) return;
  db.pragma('recursive_triggers = ON');
  db.function('dnaforge_renderer_entity_sql', () => (activeRendererStatements.has(db) ? 1 : 0));
  for (const [table, identityColumns] of [
    ['catalog_entities', '*'],
    ['catalog_entity_files', '*'],
    ['catalog_entity_links', '*'],
    ['catalog_entity_events', '*'],
    ['retained_file_source_revisions', '*'],
    ['retained_file_publication_witnesses', '*'],
    ['catalog_provider_bindings', '*'],
    ['catalog_workspace_placements', '*'],
    ['indexed_files', '*'],
    ['sequences', '*'],
    ['workspaces', 'id,name,path,repo_uuid,origin_path,access_mode,archived_at,trashed_at'],
    ['pages', '*'],
    ['entity_projection_sources', '*'],
    ['notebook_reference_projections', '*'],
    ['notebook_reference_occurrences', '*'],
    ['notebook_saved_reference_retention', '*'],
    ['entity_references', '*'],
    ['entity_reference_revisions', '*'],
  ]) {
    for (const operation of [
      'INSERT',
      identityColumns === '*' ? 'UPDATE' : `UPDATE OF ${identityColumns}`,
      'DELETE',
    ]) {
      const suffix = operation.split(' ')[0].toLowerCase();
      db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_${table}_${suffix}
        BEFORE ${operation} ON main.${table}
        WHEN dnaforge_renderer_entity_sql() = 1
        BEGIN SELECT RAISE(ABORT, 'ENTITY_IDENTITY_REQUIRES_NATIVE_COMMAND'); END;`);
    }
  }
  const authorityTables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND (
        name GLOB 'lims_*'
        OR name GLOB 'scientific_*'
        OR name GLOB 'workspace_sync_*'
        OR name GLOB 'org_registry_*'
        OR name GLOB 'molecular_catalog_*'
        OR name GLOB 'administration_*'
      )`
    )
    .all() as Array<{ name: string }>;
  for (const { name } of authorityTables) {
    if (
      !/^(?:lims|scientific|workspace_sync|org_registry|molecular_catalog|administration)_[a-z0-9_]+$/u.test(
        name
      )
    )
      throw new Error('Invalid native authority table name.');
    const reason = name.startsWith('scientific_')
      ? 'SCIENTIFIC_AUTHORITY_REQUIRES_NATIVE_COMMAND'
      : name.startsWith('lims_')
        ? 'REGISTRY_AUTHORITY_REQUIRES_NATIVE_COMMAND'
        : 'MAIN_AUTHORITY_REQUIRES_NATIVE_COMMAND';
    for (const operation of ['INSERT', 'UPDATE', 'DELETE'])
      db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_${name}_${operation.toLowerCase()}
      BEFORE ${operation} ON main.${name} WHEN dnaforge_renderer_entity_sql()=1
      BEGIN SELECT RAISE(ABORT, '${reason}'); END;`);
  }
  for (const table of MAIN_ONLY_TABLES) {
    if (!hasTable(db, table)) continue;
    for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_${table}_${operation.toLowerCase()}
        BEFORE ${operation} ON main.${table} WHEN dnaforge_renderer_entity_sql()=1
        BEGIN SELECT RAISE(ABORT, 'MAIN_AUTHORITY_REQUIRES_NATIVE_COMMAND'); END;`);
    }
  }
  if (hasTable(db, 'settings')) {
    db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_settings_protected_insert
      BEFORE INSERT ON main.settings WHEN dnaforge_renderer_entity_sql()=1
        AND ${protectedSettingsKeyCondition('NEW.key')}
      BEGIN SELECT RAISE(ABORT, 'PROTECTED_SETTING_REQUIRES_NATIVE_COMMAND'); END;
      CREATE TEMP TRIGGER dnaforge_renderer_settings_protected_update
      BEFORE UPDATE ON main.settings WHEN dnaforge_renderer_entity_sql()=1
        AND (${protectedSettingsKeyCondition('OLD.key')} OR ${protectedSettingsKeyCondition('NEW.key')})
      BEGIN SELECT RAISE(ABORT, 'PROTECTED_SETTING_REQUIRES_NATIVE_COMMAND'); END;
      CREATE TEMP TRIGGER dnaforge_renderer_settings_protected_delete
      BEFORE DELETE ON main.settings WHEN dnaforge_renderer_entity_sql()=1
        AND ${protectedSettingsKeyCondition('OLD.key')}
      BEGIN SELECT RAISE(ABORT, 'PROTECTED_SETTING_REQUIRES_NATIVE_COMMAND'); END;`);
  }
  const hasOrgRegistryRecords = hasTable(db, 'org_registry_local_records');
  db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_legacy_primer_creation
    BEFORE INSERT ON main.primers WHEN dnaforge_renderer_entity_sql()=1
    BEGIN SELECT RAISE(ABORT, 'PRIMER_CREATION_REQUIRES_NATIVE_COMMAND'); END;
    CREATE TEMP TRIGGER dnaforge_renderer_legacy_primer_identity
    BEFORE UPDATE OF id,workspace_id ON main.primers WHEN dnaforge_renderer_entity_sql()=1
      AND (NEW.id IS NOT OLD.id OR NEW.workspace_id IS NOT OLD.workspace_id)
    BEGIN SELECT RAISE(ABORT, 'PRIMER_IDENTITY_REQUIRES_NATIVE_COMMAND'); END;`);
  const writableLegacyOwner = (owner: string) =>
    `(${owner} IS NULL OR EXISTS(SELECT 1 FROM workspaces WHERE id=${owner} AND access_mode='writable' AND archived_at IS NULL AND trashed_at IS NULL))`;
  const bindingPrimer = '(SELECT origin_details FROM primers WHERE id=OLD.primer_id)';
  const bindingWorkspace = '(SELECT workspace_id FROM primers WHERE id=OLD.primer_id)';
  for (const [table, primerId, details, owner] of [
    ['primers', 'OLD.id', 'OLD.origin_details', 'OLD.workspace_id'],
    ['primer_bindings', 'OLD.primer_id', bindingPrimer, bindingWorkspace],
  ]) {
    const enrolledExclusion = hasOrgRegistryRecords
      ? ` AND NOT ${enrolledPrimerCondition(primerId)}`
      : '';
    db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_legacy_${table}_deletion
      BEFORE DELETE ON main.${table} WHEN dnaforge_renderer_entity_sql()=1
        AND ${writableLegacyOwner(owner)} AND NOT ${canonicalPrimerProjectionSql(primerId, details)}${enrolledExclusion}
      BEGIN SELECT RAISE(ABORT, 'PRIMER_DELETION_REQUIRES_NATIVE_COMMAND'); END;`);
  }
  for (const operation of ['UPDATE', 'DELETE'])
    db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_legacy_primer_owner_${operation.toLowerCase()}
    BEFORE ${operation} ON main.primers WHEN dnaforge_renderer_entity_sql()=1 AND NOT ${writableLegacyOwner('OLD.workspace_id')}
    BEGIN SELECT RAISE(ABORT, 'PRIMER_OWNER_REQUIRES_WRITABLE_WORKSPACE'); END;`);
  db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_legacy_binding_identity
    BEFORE UPDATE OF id,primer_id,sequence_id ON main.primer_bindings WHEN dnaforge_renderer_entity_sql()=1
      AND (NEW.id IS NOT OLD.id OR NEW.primer_id IS NOT OLD.primer_id OR NEW.sequence_id IS NOT OLD.sequence_id)
    BEGIN SELECT RAISE(ABORT, 'PRIMER_BINDING_IDENTITY_REQUIRES_NATIVE_COMMAND'); END;
    CREATE TEMP TRIGGER dnaforge_renderer_legacy_binding_replacement
    BEFORE INSERT ON main.primer_bindings WHEN dnaforge_renderer_entity_sql()=1 AND EXISTS(SELECT 1 FROM primer_bindings WHERE id=NEW.id)
    BEGIN SELECT RAISE(ABORT, 'PRIMER_BINDING_REPLACEMENT_REQUIRES_NATIVE_COMMAND'); END;`);
  for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
    const old =
      operation === 'INSERT' ? '0' : canonicalPrimerProjectionSql('OLD.id', 'OLD.origin_details');
    const next =
      operation === 'DELETE'
        ? '0'
        : `(${canonicalPrimerProjectionSql('NEW.id', 'NEW.origin_details')} OR ${canonicalPrimerProjectionSql('NEW.id', '(SELECT origin_details FROM primers WHERE id=NEW.id)')})`;
    const enrolledExclusion =
      hasOrgRegistryRecords && operation !== 'INSERT'
        ? ` AND NOT ${enrolledPrimerCondition('OLD.id')}`
        : '';
    db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_canonical_primers_${operation.toLowerCase()}
      BEFORE ${operation} ON main.primers WHEN dnaforge_renderer_entity_sql()=1 AND (${old} OR ${next})${enrolledExclusion}
      BEGIN SELECT RAISE(ABORT, 'CANONICAL_PRIMER_REQUIRES_NATIVE_COMMAND'); END;`);
    const bindingOwner = (prefix: string) =>
      `(${canonicalPrimerProjectionSql(`${prefix}.primer_id`, `(SELECT origin_details FROM primers WHERE id=${prefix}.primer_id)`)} )`;
    const oldBinding = operation === 'INSERT' ? '0' : bindingOwner('OLD');
    const nextBinding = operation === 'DELETE' ? '0' : bindingOwner('NEW');
    db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_canonical_bindings_${operation.toLowerCase()}
      BEFORE ${operation} ON main.primer_bindings WHEN dnaforge_renderer_entity_sql()=1 AND (${oldBinding} OR ${nextBinding})
      BEGIN SELECT RAISE(ABORT, 'CANONICAL_PRIMER_REQUIRES_NATIVE_COMMAND'); END;`);
    const ownerPrefix = operation === 'DELETE' ? 'OLD' : 'NEW';
    db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_legacy_binding_owner_${operation.toLowerCase()}
      BEFORE ${operation} ON main.primer_bindings WHEN dnaforge_renderer_entity_sql()=1
        AND NOT ${writableLegacyOwner(`(SELECT workspace_id FROM primers WHERE id=${ownerPrefix}.primer_id)`)}
      BEGIN SELECT RAISE(ABORT, 'PRIMER_OWNER_REQUIRES_WRITABLE_WORKSPACE'); END;`);
  }
  if (hasOrgRegistryRecords) {
    for (const operation of ['UPDATE', 'DELETE']) {
      db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_enrolled_primers_${operation.toLowerCase()}
        BEFORE ${operation} ON main.primers WHEN dnaforge_renderer_entity_sql()=1
          AND ${enrolledPrimerCondition('OLD.id')}
        BEGIN SELECT RAISE(ABORT, '${ENROLLED_PRIMER_REFUSAL}'); END;`);
    }
    for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
      const targetId = operation === 'INSERT' ? 'NEW.primer_id' : 'OLD.primer_id';
      db.exec(`CREATE TEMP TRIGGER dnaforge_renderer_enrolled_bindings_${operation.toLowerCase()}
        BEFORE ${operation} ON main.primer_bindings WHEN dnaforge_renderer_entity_sql()=1
          AND ${enrolledPrimerCondition(targetId)}
        BEGIN SELECT RAISE(ABORT, '${ENROLLED_PRIMER_REFUSAL}'); END;`);
    }
  }
  guardedDatabases.add(db);
}

export function withRendererEntitySql<T>(
  db: Database.Database,
  sql: string,
  operation: () => T
): T {
  if (/\bsaved_entity_row_versions\b/iu.test(sql))
    throw new Error('Saved entity history requires its native recovery command.');
  if (/\b(?:CREATE|DROP|ALTER|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|SAVEPOINT|RELEASE)\b/iu.test(sql))
    throw new Error('Renderer database statements cannot change database schema or authority.');
  installRendererEntitySqlGuard(db);
  activeRendererStatements.add(db);
  try {
    return operation();
  } finally {
    activeRendererStatements.delete(db);
  }
}
