import { userMessage, type UserMessage } from '@waypoint/user-messages';
import type { MigrationIssueCode } from '../../shared/benchling-migration';

export function migrationFailureReason(code: MigrationIssueCode | undefined): UserMessage {
  switch (code) {
    case 'unsafe_archive':
      return userMessage('benchling.importUnsafeArchive');
    case 'hash_mismatch':
      return userMessage('benchling.importHashMismatch');
    case 'source_unavailable':
      return userMessage('benchling.importSourceUnavailable');
    case 'insufficient_storage':
      return userMessage('benchling.importInsufficientStorage');
    case 'validation_failed':
      return userMessage('benchling.importValidationFailed');
    case 'projection_failed':
      return userMessage('benchling.importProjectionFailed');
    case 'projection_contract_restart_required':
      return userMessage('benchling.importRestartRequired');
    case 'migration_interrupted':
      return userMessage('benchling.importInterrupted');
    case 'unsupported_scope_item':
      return userMessage('benchling.importUnsupportedContent');
    default:
      return userMessage('benchling.importFailed');
  }
}
