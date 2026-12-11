'use strict';

// The production hosted-reference acceptance: each reference below is installed from the
// production hosted origin into an empty cache, opened, searched and reopened with the
// origin unreachable (e2e/electron/hosted-reference-install.e2e.ts). GRCh38 runs alone
// because its full download takes most of a job; the others run four to a shard.
//
// usage: electron-e2e-hosted-reference.cjs plan
//        electron-e2e-hosted-reference.cjs verify REPORT_JSON REFERENCE_IDS

const { readFileSync } = require('node:fs');

const REFERENCE_IDS = Object.freeze([
  'grch38',
  'sacCer3',
  'ce11',
  'mm39',
  'grcz12tu',
  'dm6',
  'xenTro10',
  'tair10',
  'agis1',
  'zmB73v5',
  't2tMmu8v2',
  'rheMac10',
  'mPanTro3v21',
  'mGorGor1v21',
  'mOryCun11',
  'oarRambouilletV3',
  'equCabTbT2t',
  'hs1',
  'rn8',
  'rn7',
  'danRer11',
  'pombeAsm294v3',
  'xenLae10',
  'grcg7b',
  'canFam4',
  'nibenKlab',
]);
const REFERENCES_PER_SHARD = 4;
const SPEC = 'hosted-reference-install.e2e.ts';

function testTitle(referenceId) {
  return `installs ${referenceId} from the hosted origin and reopens it offline`;
}

// An empty or absent selection means every reference. A selection keeps roster order so
// a shard's list reads the same in the plan, the job name and the report.
function parseSelection(raw) {
  if (raw === undefined || raw === '') return [...REFERENCE_IDS];
  const selected = raw.split(',');
  for (const id of selected)
    if (!REFERENCE_IDS.includes(id)) throw new Error(`Unknown hosted reference: ${id || '<empty>'}`);
  if (new Set(selected).size !== selected.length)
    throw new Error(`Hosted reference selection repeats a reference: ${raw}`);
  const ordered = REFERENCE_IDS.filter((id) => selected.includes(id));
  if (ordered.join(',') !== selected.join(','))
    throw new Error(`Hosted reference selection must follow roster order: ${raw}`);
  return selected;
}

function plan() {
  const [first, ...rest] = REFERENCE_IDS;
  const groups = [[first]];
  for (let index = 0; index < rest.length; index += REFERENCES_PER_SHARD)
    groups.push(rest.slice(index, index + REFERENCES_PER_SHARD));
  return groups.map((references, index) => ({ shard: index + 1, references: references.join(',') }));
}

function collectSpecs(suites, specs = []) {
  for (const suite of suites ?? []) {
    specs.push(...(suite.specs ?? []));
    collectSpecs(suite.suites, specs);
  }
  return specs;
}

// A shard passes only when every selected reference ran exactly once and passed. A test
// that skipped, for example because the opt-in variable was missing, fails the shard.
function verify(report, referenceIds) {
  const failures = [];
  const expected = referenceIds.map(testTitle);
  const seen = new Map();
  for (const spec of collectSpecs(report.suites)) {
    if (!String(spec.file).endsWith(SPEC)) {
      failures.push(`unexpected spec: ${spec.file} › ${spec.title}`);
      continue;
    }
    seen.set(spec.title, (seen.get(spec.title) ?? 0) + 1);
    const results = spec.tests?.flatMap((test) => test.results ?? []) ?? [];
    const statuses = results.map((result) => result.status);
    if (spec.tests?.length !== 1 || statuses.length !== 1 || statuses[0] !== 'passed')
      failures.push(`${spec.title}: ${statuses.join(', ') || 'did not run'}`);
  }
  for (const title of expected)
    if (seen.get(title) !== 1) failures.push(`${title}: ran ${seen.get(title) ?? 0} times`);
  for (const title of seen.keys())
    if (!expected.includes(title)) failures.push(`${title}: not selected for this shard`);
  if (report.errors?.length) failures.push(...report.errors.map((error) => `error: ${error.message}`));
  return failures;
}

module.exports = { REFERENCE_IDS, testTitle, parseSelection, plan, verify };

if (require.main === module) {
  const [command, reportPath, references] = process.argv.slice(2);
  if (command === 'plan') {
    process.stdout.write(`${JSON.stringify(plan())}\n`);
  } else if (command === 'verify' && reportPath && references) {
    const failures = verify(JSON.parse(readFileSync(reportPath, 'utf8')), parseSelection(references));
    if (failures.length) {
      process.stderr.write(`Hosted-reference acceptance did not pass:\n${failures.join('\n')}\n`);
      process.exit(1);
    }
    process.stdout.write(`Hosted-reference acceptance passed: ${references}\n`);
  } else {
    process.stderr.write('usage: electron-e2e-hosted-reference.cjs plan | verify REPORT_JSON REFERENCE_IDS\n');
    process.exit(2);
  }
}
