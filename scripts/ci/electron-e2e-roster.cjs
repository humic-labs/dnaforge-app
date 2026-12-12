'use strict';

// Chooses which Electron specs the CI suite runs on each platform.
//
// Every spec under e2e/electron declares its lane on its first line:
//   // @electron-lane linux
//   // @electron-lane macos-gpu
//   // @electron-lane manual: <reason>
//   // @electron-lane live-provider: <reason>
//   // @electron-lane informational
// Linux shards run the `linux` lane and macOS groups run `macos-gpu`. The other lanes
// stay runnable by hand. e2e/electron/quarantine.json lists specs the suite skips, each
// with an owner and a reason, so a failing spec stays visible instead of being deleted.

const { readdirSync, readFileSync, existsSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const SPEC_DIR = 'e2e/electron';
const QUARANTINE = 'e2e/electron/quarantine.json';
const LANES = Object.freeze({
  linux: 'linux',
  'macos-gpu': 'darwin',
  manual: null,
  'live-provider': null,
  informational: null,
});
const LANES_WITH_REASON = new Set(['manual', 'live-provider']);
const LANE_LINE = /^\s*\/\/\s*@electron-lane\s+([a-z][a-z-]*)(?::\s*(\S.*?))?\s*$/u;
const HELP =
  'Make the first line of the spec: // @electron-lane linux | macos-gpu | manual: <reason> | live-provider: <reason> | informational';

function parseLane(content, spec) {
  const [first, ...rest] = content.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  if (rest.some((line) => line.includes('@electron-lane')))
    throw new Error(`${spec} mentions @electron-lane after its first line. ${HELP}`);
  const match = LANE_LINE.exec(first);
  if (!match || !Object.hasOwn(LANES, match[1]))
    throw new Error(`${spec} has no valid @electron-lane. ${HELP}`);
  if (LANES_WITH_REASON.has(match[1]) !== Boolean(match[2]))
    throw new Error(`${spec}: @electron-lane ${match[1]} ${match[2] ? 'takes no' : 'needs a'} reason`);
  return match[1];
}

function listSpecs(root = ROOT) {
  const specs = [];
  const visit = (relative) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const file = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.endsWith('.e2e.ts')) specs.push(file);
    }
  };
  visit(SPEC_DIR);
  return specs.sort();
}

function readQuarantine(root = ROOT) {
  const file = path.join(root, QUARANTINE);
  if (!existsSync(file)) return {};
  const { version, specs } = JSON.parse(readFileSync(file, 'utf8'));
  if (version !== 1 || typeof specs !== 'object' || specs === null)
    throw new Error(`${QUARANTINE} must be { "version": 1, "specs": { ... } }`);
  for (const [spec, entry] of Object.entries(specs)) {
    if (!existsSync(path.join(root, spec))) throw new Error(`${QUARANTINE}: ${spec} does not exist`);
    for (const field of ['owner', 'reason', 'since'])
      if (typeof entry?.[field] !== 'string' || !entry[field].trim())
        throw new Error(`${QUARANTINE}: ${spec} needs a ${field}`);
  }
  return specs;
}

function readRoster(root = ROOT) {
  const quarantine = readQuarantine(root);
  const roster = { linux: [], darwin: [], manual: [], quarantined: [] };
  for (const spec of listSpecs(root)) {
    const lane = parseLane(readFileSync(path.join(root, spec), 'utf8'), spec);
    if (Object.hasOwn(quarantine, spec)) roster.quarantined.push(spec);
    else if (LANES[lane]) roster[LANES[lane]].push(spec);
    else roster.manual.push(spec);
  }
  return roster;
}

// Playwright testIgnore globs. Outside the CI suite only other platforms' specs are
// ignored, so a manual or quarantined spec still runs when named on the command line.
// DNAFORGE_E2E_PLATFORM=linux lists the Linux roster from another machine.
function testIgnore({ platform = process.env.DNAFORGE_E2E_PLATFORM || process.platform, suite = process.env.DNAFORGE_E2E_SUITE === '1', root = ROOT } = {}) {
  const roster = readRoster(root);
  const ignored = Object.entries(roster)
    .filter(([group]) => group !== platform && (suite || group === 'linux' || group === 'darwin'))
    .flatMap(([, specs]) => specs);
  return ignored.map((spec) => `**/${spec}`);
}

// Shard counts for the CI matrix, sized so each job stays well inside its timeout.
function plan(root = ROOT) {
  const roster = readRoster(root);
  const shards = (count, perShard, max) =>
    count === 0 ? [] : Array.from({ length: Math.min(max, Math.ceil(count / perShard)) }, (_, i) => i + 1);
  return {
    linux: shards(roster.linux.length, 16, 24),
    macos: shards(roster.darwin.length, 8, 8),
    counts: Object.fromEntries(Object.entries(roster).map(([group, specs]) => [group, specs.length])),
  };
}

module.exports = { parseLane, readRoster, readQuarantine, testIgnore, plan };

if (require.main === module) {
  const [command] = process.argv.slice(2);
  if (command === 'plan') process.stdout.write(`${JSON.stringify(plan())}\n`);
  else if (command === 'check') {
    const { counts } = plan();
    process.stdout.write(`${JSON.stringify(counts)}\n`);
  } else {
    process.stderr.write('usage: electron-e2e-roster.cjs plan|check\n');
    process.exit(2);
  }
}
