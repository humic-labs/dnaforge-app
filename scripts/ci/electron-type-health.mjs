import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const desktop = 'apps/desktop';
const production = desktop + '/tsconfig.privileged.json';
const tests = desktop + '/tsconfig.privileged-tests.json';
const testPath = /\.(?:test|spec)\.tsx?$|\/__(?:tests|mocks)__\//;
const commentRules = [
  [/@ts-nocheck/, 0],
  [/@ts-ignore/, 0],
  [/eslint-disable(?![-\w])/, 0],
  [/@ts-expect-error/, 0],
  [/eslint-disable-(?:next-)?line/, 1],
];

function compiler(args, options = {}) {
  return execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

export function checkTestDiagnostics(project) {
  compiler(['-p', project, '--noEmit', '--pretty', 'false'], { stdio: 'inherit' });
}

function projectInputs(config) {
  const resolved = JSON.parse(compiler(['-p', config, '--showConfig']));
  assert.ok(Array.isArray(resolved.include) && resolved.include.length, config + ' has no include');
  if (config === production) assert.ok(Array.isArray(resolved.exclude), config + ' has no exclude');
  assert.ok(Object.keys(resolved.compilerOptions).length, config + ' has no compiler options');
  return {
    options: resolved.compilerOptions,
    files: resolved.files.map((f) => join(desktop, f)).sort(),
  };
}

function checkSource(files) {
  let doubleCasts = 0;
  const counts = new Map(commentRules.map(([pattern]) => [pattern, 0]));
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    assert.deepEqual(
      source.parseDiagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      [],
      file
    );
    const seen = new Set();
    const inspect = (node) => {
      for (const range of [
        ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
        ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
      ]) {
        if (seen.has(range.pos)) continue;
        seen.add(range.pos);
        const comment = text.slice(range.pos, range.end);
        for (const [pattern] of commentRules) {
          if (pattern.test(comment)) counts.set(pattern, counts.get(pattern) + 1);
        }
      }
      if (ts.isJSDoc(node)) return;
      assert.notEqual(node.kind, ts.SyntaxKind.AnyKeyword, file + ' uses the any type');
      if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        let inner = node.expression;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        if (
          (ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner)) &&
          inner.type.kind === ts.SyntaxKind.UnknownKeyword
        )
          doubleCasts++;
      }
      for (const child of node.getChildren(source)) inspect(child);
    };
    inspect(source);
  }
  for (const [pattern, limit] of commentRules)
    assert.ok(
      counts.get(pattern) <= limit,
      pattern + ' count ' + counts.get(pattern) + ' exceeds ' + limit
    );
  assert.ok(doubleCasts <= 3, 'Double casts through unknown exceed 3: ' + doubleCasts);
}

function checkImports() {
  const closure = compiler(['-p', production, '--listFilesOnly'])
    .trim()
    .split(/\r?\n/)
    .map((f) => f.replaceAll('\\', '/'));
  const limitsExceeded = [];
  for (const [pattern, limit] of [
    [/\/lib\.dom[^/]*\.d\.ts$/, 0],
    [/\/apps\/desktop\/src\/features\//, 14],
    [/\/renderers\/pixi\//, 29],
  ]) {
    const count = closure.filter((file) => pattern.test(file)).length;
    if (count > limit)
      limitsExceeded.push(pattern + ' import count ' + count + ' exceeds ' + limit);
  }
  assert.deepEqual(
    limitsExceeded,
    [],
    'Privileged import budgets exceeded: ' + limitsExceeded.join(', ')
  );
}

function checkTestCoverage(tracked) {
  const tested = new Set(projectInputs(tests).files);
  assert.deepEqual(
    tracked.filter((f) => testPath.test(f) && !tested.has(f)),
    [],
    'Tracked test files excluded from compiler inputs'
  );
}

function main() {
  const pkg = JSON.parse(readFileSync(join(root, desktop, 'package.json'), 'utf8'));
  assert.match(
    pkg.scripts.typecheck.split('&&')[0].trim(),
    /^tsc\b[^|]*\btsconfig\.privileged\.json\b/
  );
  const tracked = execFileSync(
    'git',
    ['ls-files', '-z', desktop + '/src/main', desktop + '/src/preload'],
    { cwd: root, encoding: 'utf8' }
  )
    .split('\0')
    .filter((f) => /\.[cm]?tsx?$/.test(f));
  const prod = projectInputs(production);
  assert.deepEqual(
    prod.files,
    tracked.filter((f) => !testPath.test(f)).sort(),
    'Compiler production roots differ from tracked main/preload source'
  );
  assert.equal(prod.options.strict, true);
  assert.equal(prod.options.noEmit, true);
  for (const flag of [
    'strictNullChecks',
    'noImplicitAny',
    'strictFunctionTypes',
    'strictBindCallApply',
    'strictPropertyInitialization',
    'useUnknownInCatchVariables',
    'alwaysStrict',
  ])
    assert.notEqual(prod.options[flag], false, flag);
  assert.ok(
    prod.options.lib?.length && prod.options.lib.every((lib) => !/^dom/i.test(lib)),
    'Expected Node-only libraries'
  );
  assert.ok(
    Array.isArray(prod.options.types) &&
      prod.options.types.every((type) => ['node', 'electron-vite/node'].includes(type)),
    'Unexpected ambient types'
  );
  const failures = [];
  for (const check of [
    () => checkSource(prod.files),
    checkImports,
    () => checkTestCoverage(tracked),
    () => checkTestDiagnostics(join(root, tests)),
  ]) {
    try {
      check();
    } catch (error) {
      console.error(error.message);
      failures.push(error);
    }
  }
  assert.equal(failures.length, 0, 'Electron type health checks failed');
  console.log(
    'Verified',
    prod.files.length,
    'privileged production files and',
    'zero test diagnostics'
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
