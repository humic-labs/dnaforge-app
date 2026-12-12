import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';

const ELECTRON_MAIN = join(__dirname, '../../apps/desktop/out/main/index.js');

export default function globalSetup(): void {
  execFileSync(
    process.execPath,
    [join(__dirname, '../../apps/desktop/scripts/ensure-dugite-git.cjs')],
    { cwd: join(__dirname, '../..'), stdio: 'inherit' }
  );
  if (!process.env.SMOKE_PACKAGED_PATH && !existsSync(ELECTRON_MAIN)) {
    throw new Error(
      `Electron build missing at ${ELECTRON_MAIN}.\n` +
        `Run: cd apps/desktop && npx electron-vite build`
    );
  }
}
