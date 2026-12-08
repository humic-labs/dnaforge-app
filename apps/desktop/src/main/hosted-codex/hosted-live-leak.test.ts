import { describe, expect, it } from 'vitest';

import { liveSessionFixture } from './__tests__/live-session-fixture';
import { canRunLive, LIVE_MODELS } from './live-model-fixture';
import { createSupervisorDriver } from './supervisor-driver';
import { assertNoInternalIdentifiers } from './user-visible-projection';

describe.skipIf(!canRunLive())('what a failing turn carries', () => {
  const startSession = liveSessionFixture('hosted-leak-');

  it('does not put provider internals in front of the user', async () => {
    const { session } = await startSession({
      runId: 'leak-run',
      requestTimeoutMs: 60_000,
      step: (() =>
        (async function* () {
          throw new Error(
            'unexpected status 401 Unauthorized: Missing bearer, url: ' +
              'https://example-resource.openai.azure.com/openai/v1/responses, ' +
              'deployment: staging-model-auto, cf-ray: a2e484ad7dcf9d09-SJC'
          );
        })()) as never,
    });

    const driver = createSupervisorDriver({ supervisor: session.appServer.supervisor });
    const errorText: string[] = [];
    const settled = new Promise<void>((resolve) => {
      driver.onNotification((notification) => {
        if (notification.method === 'error') {
          errorText.push(JSON.stringify(notification.params));
        }
        if (notification.method === 'turn/completed' || notification.method === 'error') resolve();
      });
    });
    driver.onServerRequest((request) => request.refuse('not under test'));

    await driver.send('say something');
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 60_000))]);

    expect(
      errorText.length,
      'the turn did not fail, so there is nothing to inspect'
    ).toBeGreaterThan(0);

    // eslint-disable-next-line no-console
    console.log(`[leak] child saw: ${errorText[0]?.slice(0, 220)}`);

    const combined = errorText.join('\n');
    expect(combined).not.toContain('openai.azure.com');
    expect(combined).not.toContain('staging-model-auto');
    expect(combined).not.toContain('cf-ray');

    expect(() => assertNoInternalIdentifiers(combined, 'the error the child received')).toThrow(
      /internal identifier/u
    );
  }, 180_000);
});
