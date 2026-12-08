import { describe, expect, it } from 'vitest';

import { liveSessionFixture } from './__tests__/live-session-fixture';
import { canRunLive, liveApiKey, LIVE_MODELS } from './live-model-fixture';
import { createSupervisorDriver } from './supervisor-driver';
import { createUpstreamStep } from './upstream-responses';

describe.skipIf(!canRunLive())('stopping a live turn', () => {
  const startSession = liveSessionFixture('hosted-stop-');

  it('winds a running turn down through the protocol rather than killing the child', async () => {
    const { session } = await startSession({
      runId: 'stop-run',
      step: createUpstreamStep({
        apiKey: liveApiKey(),
        runId: 'stop-run',
        providerModel: LIVE_MODELS.tools,
      }) as never,
    });

    const driver = createSupervisorDriver({ supervisor: session.appServer.supervisor });
    const seen: string[] = [];
    const started = new Promise<void>((resolve) => {
      driver.onNotification((notification) => {
        seen.push(notification.method);
        if (notification.method === 'turn/started') resolve();
      });
    });
    driver.onServerRequest((request) => request.refuse('not under test'));

    await driver.send('Count slowly from 1 to 200, one number per line, with no other text.');
    await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 60_000))]);
    expect(seen, 'the turn never started, so there was nothing to stop').toContain('turn/started');

    const threadId = driver.threadId;
    const turnId = driver.turnId;
    expect(threadId, 'no thread to interrupt').not.toBeNull();
    expect(turnId, 'no turn to interrupt').not.toBeNull();

    session.appServer.supervisor.interrupt();
    await new Promise((resolve) => setTimeout(resolve, 8_000));

    expect(session.appServer.supervisor.isTerminated).toBe(false);

    const after = seen.filter((method) => method === 'turn/completed' || method === 'error');
    expect(after.length, 'the turn never ended after the interrupt').toBeGreaterThan(0);
  }, 240_000);
});
