import { parentPort } from 'node:worker_threads';

import { fingerprintSequenceSourceOnCurrentThread } from './sequence-source-fingerprint-job';

const port = parentPort;
if (!port) throw new Error('Sequence fingerprint worker started without a parent port.');

port.once('message', async ({ path, fileKind }: { path: string; fileKind: string }) => {
  port.postMessage(await fingerprintSequenceSourceOnCurrentThread(path, fileKind));
});
