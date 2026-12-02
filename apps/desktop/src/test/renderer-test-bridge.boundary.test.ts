// @vitest-environment node
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const mainSource = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8');
const mainAst = ts.createSourceFile(
  'main.tsx',
  mainSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);

function staticImportSpecifiers(ast: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  for (const statement of ast.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      !statement.importClause?.isTypeOnly &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  return specifiers;
}

describe('renderer entrypoint test-bridge boundary', () => {
  it('excludes test-only store and domain static imports from main.tsx', () => {
    const imports = staticImportSpecifiers(mainAst);
    for (const forbidden of [
      './features/sequence/store',
      './features/sequence/annotation-review-store',
      './features/page/store',
      './features/design/store',
      './features/canvas/store',
      './features/sequence-clipboard/store',
      './features/structure-drawer',
      './stores/auth-store',
      '@waypoint/genome-renderer',
      '@waypoint/workspace-editor',
      './test/renderer-test-bridge',
    ]) {
      expect(imports).not.toContain(forbidden);
    }
  });

  it('loads renderer-test-bridge dynamically only behind a dev/test environment guard', () => {
    expect(mainSource).toContain("import('./test/renderer-test-bridge')");
    expect(mainSource).not.toContain('getStructureDrawerState');
    expect(mainSource).not.toContain('hostedToolRequiresUserApproval');
    expect(mainSource.split('\n').length).toBeLessThan(350);
  });
});
