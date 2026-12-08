import { describe, expect, it } from 'vitest';
import { migrationFailureReason } from './migration-failure-reason';

describe('terminal local import bounded diagnosis', () => {
  it.each([
    ['unsafe_archive', 'The export could not be read safely.'],
    ['hash_mismatch', 'The export changed or could not be verified.'],
    ['source_unavailable', 'The selected export is missing or could not be read.'],
    ['insufficient_storage', 'There was not enough free space to finish the import.'],
    ['validation_failed', 'Some imported content did not pass validation.'],
    ['projection_failed', 'DNAForge could not save the imported content.'],
    [
      'projection_contract_restart_required',
      'An import format change requires a new import from the original export.',
    ],
    ['migration_interrupted', 'The import was interrupted before it finished.'],
    ['unsupported_scope_item', 'This export contains content that this import does not support.'],
  ] as const)('maps the closed %s class without diagnosing a private exception', (code, text) => {
    expect(migrationFailureReason(code)).toBe(text);
  });

  it.each([undefined, 'internal_invariant', '/private/customer/ACTG.zip', 'future_code'])(
    'keeps unknown and broad internal classes bounded (%s)',
    (code) => {
      expect(migrationFailureReason(code as never)).toBe(
        'DNAForge could not complete this import.'
      );
    }
  );
});
