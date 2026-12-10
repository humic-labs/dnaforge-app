const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');
const ts = require('typescript');

const names = [
  'UI_NAVIGATION_ROW_CLASS',
  'UI_NAVIGATION_PRIMARY_CLASS',
  'UI_NAVIGATION_TEXT_CLASS',
  'UI_NAVIGATION_LINE_CLASS',
  'UI_NAVIGATION_TITLE_CLASS',
  'UI_NAVIGATION_DETAIL_CLASS',
];

function sourceConstants(file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  assert.equal(source.parseDiagnostics.length, 0, `Invalid navigation source: ${file}`);
  const declarations = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (!statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      const name = declaration.name.text;
      declarations.set(name, [...(declarations.get(name) ?? []), declaration.initializer]);
    }
  }
  return (name) => {
    const matches = declarations.get(name) ?? [];
    assert.equal(matches.length, 1, `Expected one ${name} in ${file}`);
    assert.ok(matches[0], `Missing value for ${name} in ${file}`);
    return matches[0];
  };
}

function literal(node) {
  assert.ok(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
  return node.text;
}

function navigationStyleClasses(applicationRoot) {
  const readStyle = sourceConstants(
    join(applicationRoot, 'apps/desktop/src/components/ui/styles.ts')
  );
  let interactionClass;
  const value = (node) => {
    if (!ts.isTemplateExpression(node)) return literal(node);
    return (
      node.head.text +
      node.templateSpans
        .map(({ expression, literal: tail }) => {
          assert.ok(ts.isIdentifier(expression) && expression.text === 'INTERACTION_CLASS');
          if (interactionClass === undefined) {
            const desktop = createRequire(join(applicationRoot, 'apps/desktop/package.json'));
            const menuEntry = desktop.resolve('@waypoint/ui-components/menu');
            const readAppearance = sourceConstants(join(dirname(menuEntry), 'appearance.ts'));
            interactionClass = literal(readAppearance('INTERACTION_CLASS'));
          }
          return interactionClass + tail.text;
        })
        .join('')
    );
  };
  return Object.fromEntries(names.map((name) => [name, value(readStyle(name))]));
}

module.exports = { navigationStyleClasses };
