import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COORDINATOR_HEAP = '--max-old-space-size=4096';

function withCoordinatorHeap(nodeOptions = '') {
  return /--max-old-space-size=/u.test(nodeOptions)
    ? nodeOptions
    : `${nodeOptions} ${COORDINATOR_HEAP}`.trim();
}

export async function runDesktopTests(args, { spawnImpl = spawnSync } = {}) {
  const result = spawnImpl('pnpm', ['exec', 'vitest', 'run', ...args], {
    cwd: desktopRoot,
    env: {
      ...process.env,
      NODE_OPTIONS: withCoordinatorHeap(process.env.NODE_OPTIONS),
    },
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runDesktopTests(process.argv.slice(2).filter((arg) => arg !== '--'))
    .then((status) => {
      process.exitCode = status;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
