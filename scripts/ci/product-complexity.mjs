import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scoreTypeScript } from './score-typescript.mjs';

const files = execFileSync('git', ['ls-files', '-z', '--', 'apps', 'packages'], {
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
})
  .split('\0')
  .filter((file) => /\.(?:[cm]?[jt]sx?|py)$/.test(file))
  .filter(
    (file) =>
      !/(?:^|\/)(?:__tests__|tests|__fixtures__|generated|vendor|test-fixtures|benchling-migration)(?:\/|$)|\.(?:test|spec|e2e)\.|\.d\.ts$/.test(
        file
      )
  );
const python = files.filter((file) => file.endsWith('.py'));
const records = python.length
  ? JSON.parse(
      execFileSync('python3', [fileURLToPath(new URL('./score-python.py', import.meta.url))], {
        input: JSON.stringify(python),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
    )
  : [];
for (const file of files) {
  if (!file.endsWith('.py')) records.push(scoreTypeScript(readFileSync(file, 'utf8'), file));
}
if (records.length === 0) throw new Error('No product source files were scored');
const functions = records.flatMap((record) =>
  record.functions.map((fn) => ({ file: record.fileName, ...fn }))
);
const topFunctions = functions
  .sort(
    (a, b) =>
      b.cyclomatic - a.cyclomatic || b.cognitive - a.cognitive || a.file.localeCompare(b.file)
  )
  .slice(0, 5);
const topFiles = records
  .map((record) => ({
    file: record.fileName,
    functions: record.functions.length,
    maxCyclomatic: record.functions.reduce((max, fn) => Math.max(max, fn.cyclomatic), 0),
    maxCognitive: record.functions.reduce((max, fn) => Math.max(max, fn.cognitive), 0),
    loc: record.functions.reduce((max, fn) => Math.max(max, fn.line + fn.loc - 1), 0),
  }))
  .sort((a, b) => b.maxCyclomatic - a.maxCyclomatic || b.loc - a.loc)
  .slice(0, 5);
const typeDebt = records.reduce(
  (counts, { typeDebt }) => {
    counts.any += typeDebt?.anyCount ?? 0;
    counts.unknown += typeDebt?.unknownCount ?? 0;
    counts.asUnknownAs += typeDebt?.asUnknownAs ?? 0;
    return counts;
  },
  { any: 0, unknown: 0, asUnknownAs: 0 }
);
console.log(
  JSON.stringify(
    {
      source: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      filesScored: records.length,
      functionsScored: functions.length,
      typeDebt,
      topFunctions,
      topFiles,
    },
    null,
    2
  )
);
