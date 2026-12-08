import type { MigrationIssueCode } from '../../shared/benchling-migration';

export function migrationFailureReason(code: MigrationIssueCode | undefined): string {
  switch (code) {
    case 'unsafe_archive':
      return 'The export could not be read safely.';
    case 'hash_mismatch':
      return 'The export changed or could not be verified.';
    case 'source_unavailable':
      return 'The selected export is missing or could not be read.';
    case 'insufficient_storage':
      return 'There was not enough free space to finish the import.';
    case 'validation_failed':
      return 'Some imported content did not pass validation.';
    case 'projection_failed':
      return 'DNAForge could not save the imported content.';
    case 'projection_contract_restart_required':
      return 'An import format change requires a new import from the original export.';
    case 'migration_interrupted':
      return 'The import was interrupted before it finished.';
    case 'unsupported_scope_item':
      return 'This export contains content that this import does not support.';
    default:
      return 'DNAForge could not complete this import.';
  }
}
