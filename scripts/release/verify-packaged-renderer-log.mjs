import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function assertPackagedRendererHealthy(log) {
  if (/\[App\] Failed to open workspace source:/iu.test(log)) {
    throw new Error('Renderer workspace import failed.');
  }
  if (/sentry-ipc/iu.test(log)) throw new Error('Renderer sentry-ipc error storm.');
  if (/Maximum update depth exceeded/iu.test(log))
    throw new Error('Renderer infinite render loop.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Require the packaged application log.');
    assertPackagedRendererHealthy(readFileSync(process.argv[2], 'utf8'));
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Renderer verification failed.'}\n`
    );
    process.exitCode = 1;
  }
}
