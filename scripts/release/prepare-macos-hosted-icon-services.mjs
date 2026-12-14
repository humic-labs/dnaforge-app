import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function prepareHostedIconServices({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  uid = process.getuid?.(),
  run = spawnSync,
} = {}) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'Hosted icon preparation refuses local execution');
  assert.equal(env.DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT, 'github-hosted', 'An ephemeral GitHub-hosted runner is required');
  const receipt = { schema: 'dnaforge.hosted-icon-services/v1', platform, arch, applied: false };
  if (platform !== 'darwin' || arch !== 'x64') return receipt;
  const invoke = (args) => run('/bin/launchctl', args, { encoding: 'utf8', timeout: 5000 });
  const version = run('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(version.status, 0, 'Could not identify the hosted macOS version');
  receipt.osVersion = version.stdout.trim();
  if (!/^26\./u.test(receipt.osVersion)) return receipt;
  assert.ok(Number.isSafeInteger(uid) && uid >= 500, 'A disposable login-session UID is required');
  const service = `gui/${uid}/com.apple.iconservices.iconservicesagent`;
  const before = invoke(['print', service]);
  const disabled = invoke(['disable', service]);
  assert.equal(disabled.status, 0, `Could not disable the broken hosted icon agent: ${disabled.stderr}`);
  const bootout = invoke(['bootout', service]);
  const after = invoke(['print', service]);
  assert.ok(after.status !== 0 && /Could not find service/iu.test(after.stderr), `Hosted icon agent remains registered: ${bootout.stderr || after.stderr}`);
  const state = invoke(['print-disabled', `gui/${uid}`]);
  assert.equal(state.status, 0, 'Could not verify the hosted service override');
  assert.match(state.stdout, /"com\.apple\.iconservices\.iconservicesagent"\s*=>\s*(?:true|disabled)\s*(?:\n|$)/u);
  return {
    ...receipt,
    applied: true,
    service,
    previouslyLoaded: before.status === 0,
    priorCrashCount: /successive crashes = (\d+)/u.exec(before.stdout || '')?.[1] ?? null,
    lastTermination: /last terminating signal = ([^\n]+)/u.exec(before.stdout || '')?.[1] ?? null,
    workaround: 'https://github.com/actions/runner-images/issues/14751',
  };
}

export function verifyLegacyIconLookup(directory, { run = spawnSync } = {}) {
  const source = join(directory, 'legacy-icon-probe.js');
  writeFileSync(source, `ObjC.import('AppKit');
const image = $.NSWorkspace.sharedWorkspace.iconForFile('/System/Library/CoreServices/Finder.app');
const length = Number(image.TIFFRepresentation.length);
if (!Number.isSafeInteger(length) || length <= 0) throw new Error('Empty legacy icon');
'legacy_icon_ready bytes=' + length;
`);
  let failure = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = run('/usr/bin/osascript', ['-l', 'JavaScript', source], { encoding: 'utf8', timeout: 20000 });
    if (result.status === 0 && /^legacy_icon_ready bytes=[1-9]\d*/u.test(result.stdout ?? '')) return result.stdout.trim();
    failure = result.error?.message || result.stderr || result.stdout || `exit ${result.status}`;
  }
  assert.fail(`Legacy icon lookup remains unavailable: ${failure}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const receipt = prepareHostedIconServices();
  const directory = process.argv[2];
  assert.ok(directory && isAbsolute(directory), 'An absolute hosted evidence directory is required');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'hosted-icon-services.json');
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
  if (receipt.applied) receipt.legacyProbe = verifyLegacyIconLookup(directory);
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify(receipt));
}
