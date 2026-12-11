import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { updateAcceptanceOutage } from './update-acceptance-outage.mjs';

export function predecessorPolicyModule(ref, cwd) {
  if (!/^v\d+\.\d+\.\d+$/.test(ref)) throw new Error('Predecessor must be a stable version tag');
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sourceSha = git('rev-parse', `${ref}^{commit}`);
  const policy = updateAcceptanceOutage(ref.slice(1), 'https://primary.example');
  if (policy.knownSourceSha && policy.knownSourceSha !== sourceSha) {
    throw new Error('Known public predecessor tag moved');
  }
  let source;
  let path;
  for (const candidate of [
    'apps/desktop/src/main/update-authority.ts',
    'apps/desktop/src/main/auto-updater.ts',
  ]) {
    try {
      source = git('show', `${sourceSha}:${candidate}`);
      path = candidate;
      break;
    } catch {}
  }
  if (!source) throw new Error('Predecessor updater source is unavailable');
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names = new Set(['isUpdateOriginFailoverEligible', 'getErrorMessage', 'errorMessage']);
  const functions = ast.statements.filter(
    (statement) => ts.isFunctionDeclaration(statement) && names.has(statement.name?.text)
  );
  if (!functions.some((statement) => statement.name.text === 'isUpdateOriginFailoverEligible')) {
    throw new Error('Predecessor classifier is unavailable; cannot claim compatibility');
  }
  const compiled = ts.transpileModule(
    functions.map((statement) => statement.getText(ast)).join('\n'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }
  ).outputText;
  return `${compiled}\nexports.sourceSha = ${JSON.stringify(sourceSha)};\nexports.version = ${JSON.stringify(ref.slice(1))};\n`;
}
