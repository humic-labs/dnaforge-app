import { describe, expect, it } from 'vitest';
import { execTool } from './test-helpers';
import { createNotebookDocumentTool, notebookDocumentSchema } from './notebook-document';

describe('one native notebook insertion interface', () => {
  it.each([
    { kind: 'entity', type: 'sequence', entityId: 'native-sequence' },
    { kind: 'entity', type: 'page', entityId: 'native-page' },
    { kind: 'entity', type: 'primer', entityId: 'native-primer' },
    { kind: 'file', path: '/project/figure.png', expectedRevision: 'source-revision' },
    { kind: 'file', path: '/project/structure.pdb', expectedRevision: 'source-revision' },
    { kind: 'table', rows: 3, columns: 2 },
  ])('accepts a typed $kind source through insert', (source) => {
    expect(
      notebookDocumentSchema.safeParse({
        pageId: 'notebook',
        expectedRevision: 'draft',
        operation: { kind: 'insert', index: 1, source },
      }).success
    ).toBe(true);
  });

  it('refuses forged entity labels and uninspected source files', () => {
    for (const source of [
      { kind: 'entity', type: 'sequence', entityId: 'native-sequence', label: 'Forged label' },
      { kind: 'file', path: '/project/figure.png' },
    ]) {
      expect(
        notebookDocumentSchema.safeParse({
          pageId: 'notebook',
          expectedRevision: 'draft',
          operation: { kind: 'insert', index: 1, source },
        }).success
      ).toBe(false);
    }
  });
});

it.each(['inspect', 'inspect-conflict'] as const)(
  'requires the native owner for direct renderer %s requests',
  async (kind) => {
    const result = await execTool(createNotebookDocumentTool([]), {
      pageId: 'notebook',
      operation: { kind },
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'NOTEBOOK_NATIVE_ROUTE_REQUIRED',
      stateChanged: false,
      retriable: false,
      partialEffects: [],
    });
  }
);
