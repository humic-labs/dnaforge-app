'use strict';

// The production hosted-reference acceptance: each reference below is installed from the
// production hosted origin into an empty cache, opened, searched and reopened with the
// origin unreachable (e2e/electron/hosted-reference-install.e2e.ts). GRCh38 runs alone
// because its full download takes most of a job; the others run four to a shard.
//
// usage: electron-e2e-hosted-reference.cjs plan [REFERENCE_IDS]
//        electron-e2e-hosted-reference.cjs verify REPORT_JSON REFERENCE_IDS

const { appendFileSync, readFileSync } = require('node:fs');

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
// References the default selection leaves out, each with an owner, a date and the reason,
// as e2e/electron/quarantine.json does for specs. Naming a quarantined reference still runs
// it, so a fix can be checked. Fix the cause and delete the entry.
const QUARANTINE = Object.freeze({
  nibenKlab: Object.freeze({
    owner: '@pnciaccia',
    since: '2026-12-11',
    reason:
      'published gene-search index is empty; Find returns no gene names until it is republished',
  }),
});
const REFERENCES_PER_SHARD = 4;
const SPEC = 'hosted-reference-install.e2e.ts';

function testTitle(referenceId) {
  return `installs ${referenceId} from the hosted origin and reopens it offline`;
}

function checkQuarantine(quarantine) {
  for (const [id, entry] of Object.entries(quarantine)) {
    if (!REFERENCE_IDS.includes(id))
      throw new Error(`Quarantined hosted reference is not in the roster: ${id}`);
    for (const field of ['owner', 'reason', 'since'])
      if (typeof entry?.[field] !== 'string' || !entry[field].trim())
        throw new Error(`Quarantined hosted reference ${id} needs a ${field}`);
  }
  return quarantine;
}
checkQuarantine(QUARANTINE);

// An empty or absent selection means every reference that is not quarantined. A selection
// keeps roster order so a shard's list reads the same in the plan, the job name and the report.
function parseSelection(raw) {
  if (raw === undefined || raw === '')
    return REFERENCE_IDS.filter((id) => !Object.hasOwn(QUARANTINE, id));
  const selected = raw.split(',');
  for (const id of selected)
    if (!REFERENCE_IDS.includes(id))
      throw new Error(`Unknown hosted reference: ${id || '<empty>'}`);
  if (new Set(selected).size !== selected.length)
    throw new Error(`Hosted reference selection repeats a reference: ${raw}`);
  const ordered = REFERENCE_IDS.filter((id) => selected.includes(id));
  if (ordered.join(',') !== selected.join(','))
    throw new Error(`Hosted reference selection must follow roster order: ${raw}`);
  return selected;
}

function plan(raw) {
  const selected = parseSelection(raw);
  const groups = selected[0] === 'grch38' ? [['grch38']] : [];
  const rest = selected.slice(groups.length);
  for (let index = 0; index < rest.length; index += REFERENCES_PER_SHARD)
    groups.push(rest.slice(index, index + REFERENCES_PER_SHARD));
  return groups.map((references, index) => ({
    shard: index + 1,
    references: references.join(','),
  }));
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
  if (report.errors?.length)
    failures.push(...report.errors.map((error) => `error: ${error.message}`));
  return failures;
}

// A shard's verdict lines. A quarantined reference this shard did not run is listed as
// quarantined, never as passed.
function verdict(failures, referenceIds) {
  const lines = failures.length
    ? ['Hosted-reference acceptance did not pass:', ...failures]
    : [`Hosted-reference acceptance passed: ${referenceIds.join(', ')}`];
  for (const [id, { owner, since, reason }] of Object.entries(QUARANTINE)) {
    if (!referenceIds.includes(id))
      lines.push(`Quarantined, not run: ${id}: ${reason} (${owner}, since ${since})`);
    else if (!failures.length)
      lines.push(`${id} passed while quarantined: delete its quarantine entry`);
  }
  return lines;
}

module.exports = {
  REFERENCE_IDS,
  QUARANTINE,
  testTitle,
  checkQuarantine,
  parseSelection,
  plan,
  verify,
  verdict,
};

if (require.main === module) {
  const [command, reportPath, references] = process.argv.slice(2);
  if (command === 'plan') {
    process.stdout.write(`${JSON.stringify(plan(reportPath))}\n`);
  } else if (command === 'verify' && reportPath && references) {
    const selected = parseSelection(references);
    const failures = verify(JSON.parse(readFileSync(reportPath, 'utf8')), selected);
    const lines = verdict(failures, selected);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `${lines.map((line) => `- ${line}`).join('\n')}\n`
      );
    (failures.length ? process.stderr : process.stdout).write(`${lines.join('\n')}\n`);
    if (failures.length) process.exit(1);
  } else {
    process.stderr.write(
      'usage: electron-e2e-hosted-reference.cjs plan [REFERENCE_IDS] | verify REPORT_JSON REFERENCE_IDS\n'
    );
    process.exit(2);
  }
}
