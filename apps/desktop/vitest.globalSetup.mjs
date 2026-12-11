import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default function setup() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.join(here, 'scripts', 'install-test-sqlite.cjs');
  try {
    execFileSync(process.execPath, [script], { stdio: 'inherit' });
  } catch (err) {
    console.warn(
      '\n[vitest globalSetup] Could not prepare the locked better-sqlite3 test binding; ' +
        'DB-backed tests will fail until it is installed.\n' +
        '  Fix: node apps/desktop/scripts/install-test-sqlite.cjs\n' +
        `  Cause: ${err instanceof Error ? err.message : String(err)}\n`
    );
  }
}
