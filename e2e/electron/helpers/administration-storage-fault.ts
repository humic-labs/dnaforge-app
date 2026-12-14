import type { ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDisposableScenarioProfileAuthorized } from '../../../apps/desktop/src/main/scenario-profile';
import type { AdministrationSettings } from '../../../apps/desktop/src/shared/administration';

const script = `import json, sqlite3, sys, urllib.parse
path, payload = sys.argv[1], json.loads(sys.argv[2])
connection = sqlite3.connect('file:' + urllib.parse.quote(path) + '?mode=rw', uri=True, timeout=5)
try:
    connection.execute('BEGIN IMMEDIATE')
    if payload['action'] == 'install':
        for trigger in payload['triggers']:
            name, key, operation = trigger['name'], trigger['key'], trigger['operation']
            if not name.replace('_', '').isalnum() or key not in ['theme', 'displayZoom', 'assemblyColorScheme', 'webglPerformance'] or operation not in ['INSERT', 'UPDATE']:
                raise RuntimeError('Invalid owned native preference fault')
            connection.execute('CREATE TRIGGER "' + name + '" BEFORE ' + operation + ' ON administration_preferences WHEN NEW.key = ' + repr(key) + " BEGIN SELECT RAISE(ABORT, 'synthetic preference refusal'); END")
    else:
        for trigger in payload['triggers']:
            name = trigger['name']
            if not name.replace('_', '').isalnum():
                raise RuntimeError('Invalid owned native preference trigger')
            connection.execute('DROP TRIGGER IF EXISTS "' + name + '"')
    connection.commit()
finally:
    connection.close()
`;

export async function refuseNativePreferenceWrites(
  app: ElectronApplication,
  profilePath: string,
  keys: Array<keyof AdministrationSettings>
): Promise<() => void> {
  const profile = realpathSync(profilePath);
  if (!isDisposableScenarioProfileAuthorized(profile))
    throw new Error('Native preference faults require the launcher-owned disposable profile.');
  const actual = await app.evaluate(({ app }) => app.getPath('userData'));
  if (realpathSync(actual) !== profile)
    throw new Error('The running Electron profile does not match this test fixture.');
  const database = join(profile, 'dnaforge.db');
  const profileIdentity = lstatSync(profile);
  const databaseIdentity = lstatSync(database);
  if (
    !profileIdentity.isDirectory() ||
    profileIdentity.isSymbolicLink() ||
    !databaseIdentity.isFile() ||
    databaseIdentity.isSymbolicLink()
  )
    throw new Error('Native preference fault paths must remain physical fixture-owned files.');
  const assertOwned = () => {
    const currentProfile = lstatSync(profile);
    const currentDb = lstatSync(database);
    if (
      !isDisposableScenarioProfileAuthorized(profile) ||
      currentProfile.dev !== profileIdentity.dev ||
      currentProfile.ino !== profileIdentity.ino ||
      currentDb.dev !== databaseIdentity.dev ||
      currentDb.ino !== databaseIdentity.ino ||
      currentDb.isSymbolicLink()
    )
      throw new Error('The disposable native preference fault target changed.');
  };
  const prefix = `appearance_owned_${randomUUID().replaceAll('-', '_')}`;
  const triggers = keys.flatMap((key, index) =>
    ['INSERT', 'UPDATE'].map((operation) => ({
      key,
      operation,
      name: `${prefix}_${index}_${operation.toLowerCase()}`,
    }))
  );
  const run = (action: 'install' | 'remove') => {
    assertOwned();
    execFileSync('python3', ['-c', script, database, JSON.stringify({ action, triggers })], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: 'pipe',
    });
  };
  run('install');
  return () => run('remove');
}
