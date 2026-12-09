import { createWatchedRuntime } from './workspace-sync-runtime-watcher-fixture';

it('keeps the idle barrier pending for a public start admitted while the upload-worker drain is pending', async () => {
  const { db, runtime, watcher, gates } = createWatchedRuntime('independent-review');
  const releaseStart = () => gates.at(-1)?.resolve();
  let releaseUpload: () => void = () => {};
  const worker = Reflect.get(runtime, 'uploadWorker') as {
    waitForIdle(workspaceUuid?: string): Promise<void>;
  };
  const drain = vi.spyOn(worker, 'waitForIdle').mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        releaseUpload = resolve;
      })
  );
  let idleSettled = false;
  let startSettled = false;
  const idle = runtime.waitForIdle('A').then(() => {
    idleSettled = true;
  });
  expect(drain).toHaveBeenCalledOnce();
  const start = runtime.ensureWatchingWorkspace('A').then(() => {
    startSettled = true;
  });
  try {
    releaseUpload();
    for (let n = 0; n < 8; n += 1) await Promise.resolve();
    console.log(
      JSON.stringify({
        idleSettled,
        startSettled,
        starts: watcher.ensureWatching.mock.calls.length,
      })
    );
    expect(idleSettled).toBe(false);
    releaseStart();
    await Promise.all([idle, start]);
  } finally {
    releaseStart();
    releaseUpload();
    await Promise.all([idle, start]);
    await runtime.stop();
    db.close();
  }
});
