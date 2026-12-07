import {
  fingerprintSequenceSourceOnCurrentThread,
  isFingerprintableFileKind,
} from './sequence-source-fingerprint-job';
import { runWorkerRequest } from './worker-request';
import { createKeyedMutex } from './workspace-git/keyed-mutex';

export { isFingerprintableFileKind };

const fingerprintWorker = createKeyedMutex();

export async function fingerprintSequenceSource(
  path: string,
  fileKind: string
): Promise<string | null> {
  if (!isFingerprintableFileKind(fileKind)) return null;
  if (process.type !== 'browser') return fingerprintSequenceSourceOnCurrentThread(path, fileKind);

  return fingerprintWorker('sequence-fingerprints', async () => {
    try {
      const { default: createWorker } =
        await import('./sequence-source-fingerprint-worker-entry?nodeWorker');
      return await runWorkerRequest<string | null, string | null>(
        createWorker({}),
        { path, fileKind },
        {
          reply: (value) => ({ value }),
          exitError: (code) =>
            new Error(`Sequence fingerprint worker exited early (code ${code}).`),
        }
      );
    } catch {
      return null;
    }
  });
}
