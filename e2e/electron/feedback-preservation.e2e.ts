// @electron-lane linux
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { expect, test as base } from './electron-fixtures';
import { FeedbackRendererBodyTiming } from './helpers/feedback-renderer-body-timing';

type Mode = 'accepted' | 'transient' | 'rate-limited' | 'response-lost' | 'stall' | 'refused';
interface FeedbackTransport {
  mode: Mode;
  posts: number;
  closedStalledResponses: number;
  stored: Map<string, string>;
  heldPost?: {
    message: string;
    response: Promise<Mode>;
    received: boolean;
    observe?: (event: string, id: string) => void;
  };
  primary?: { error: unknown };
}

const test = base.extend<{ feedbackTransport: FeedbackTransport }>({
  feedbackTransport: async ({ startupMode }, use, testInfo) => {
    void startupMode;
    const previousUrl = Object.getOwnPropertyDescriptor(process.env, 'FEEDBACK_URL');
    const transport: FeedbackTransport = {
      mode: 'accepted',
      posts: 0,
      closedStalledResponses: 0,
      stored: new Map(),
    };
    let server: Server | undefined;
    let primary: { error: unknown } | undefined;
    const cleanupFailures: Array<{ stage: string; error: unknown }> = [];
    try {
      server = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        if (request.method === 'GET') {
          response.end(JSON.stringify({ protocol: 'dnaforge.feedback.v1' }));
          return;
        }
        transport.posts += 1;
        let bytes = '';
        for await (const chunk of request) bytes += String(chunk);
        const body = JSON.parse(bytes) as { submission_id: string; message: string };
        let mode = transport.mode;
        const heldPost = transport.heldPost;
        if (heldPost?.message === body.message) {
          heldPost.observe?.('received', body.submission_id);
          response.once('close', () => {
            heldPost.observe?.(
              response.writableFinished ? 'finished' : 'disconnected',
              body.submission_id
            );
          });
          heldPost.received = true;
          mode = await heldPost.response;
        }
        if (mode === 'stall') {
          response.once('close', () => {
            transport.closedStalledResponses += 1;
          });
          return;
        }
        if (mode === 'rate-limited') {
          response.statusCode = 429;
          response.setHeader('Retry-After', '60');
          response.end('{}');
          return;
        }
        if (mode === 'transient' || mode === 'refused') {
          response.statusCode = mode === 'transient' ? 503 : 400;
          response.end('{}');
          return;
        }
        const previous = transport.stored.get(body.submission_id);
        if (previous && previous !== body.message) {
          response.statusCode = 409;
          response.end('{}');
          return;
        }
        transport.stored.set(body.submission_id, body.message);
        if (mode === 'response-lost') {
          transport.mode = 'accepted';
          request.socket.destroy();
          return;
        }
        response.statusCode = previous ? 200 : 201;
        response.end(JSON.stringify({ submission_id: body.submission_id }));
      });
      const listening = once(server, 'listening');
      server.listen(0, '127.0.0.1');
      await listening;
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Contained feedback transport did not bind');
      process.env.FEEDBACK_URL = `http://127.0.0.1:${address.port}/contained-feedback`;
      await use(transport);
    } catch (error) {
      primary = { error };
    } finally {
      let closed: Promise<void> | undefined;
      try {
        if (server?.listening) {
          closed = new Promise<void>((resolve, reject) => {
            server!.close((error) => (error ? reject(error) : resolve()));
          });

          void closed.catch(() => undefined);
        }
      } catch (error) {
        cleanupFailures.push({ stage: 'server-close', error });
      }
      try {
        server?.closeAllConnections();
      } catch (error) {
        cleanupFailures.push({ stage: 'server-connections', error });
      }
      try {
        await closed;
      } catch (error) {
        cleanupFailures.push({ stage: 'server-close-callback', error });
      }
      try {
        if (previousUrl) Object.defineProperty(process.env, 'FEEDBACK_URL', previousUrl);
        else delete process.env.FEEDBACK_URL;
      } catch (error) {
        cleanupFailures.push({ stage: 'environment-restore', error });
      }
      if (cleanupFailures.length) {
        try {
          await testInfo.attach('contained-feedback-cleanup', {
            body: Buffer.from(
              JSON.stringify({ stages: cleanupFailures.map(({ stage }) => stage) })
            ),
            contentType: 'application/json',
          });
        } catch (error) {
          cleanupFailures.push({ stage: 'cleanup-attachment', error });
        }
        try {
          for (const { stage } of cleanupFailures)
            testInfo.annotations.push({ type: 'cleanup-failure', description: stage });
        } catch (error) {
          cleanupFailures.push({ stage: 'cleanup-annotation', error });
        }
      }
    }
    if (primary) throw primary.error;

    if (!transport.primary && testInfo.errors.length === 0 && cleanupFailures.length) {
      if (cleanupFailures.length === 1) throw cleanupFailures[0].error;
      throw new AggregateError(
        cleanupFailures.map(({ error }) => error),
        'Contained feedback cleanup unresolved'
      );
    }
  },

  workspace: async ({ feedbackTransport, workspace }, use) => {
    void feedbackTransport;
    await use(workspace);
  },
});
test.use({ sidecarOwnership: 'electron' });

async function compose(page: import('@playwright/test').Page, message: string): Promise<void> {
  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await page.getByRole('textbox', { name: 'Feedback message' }).fill(message);
}

test('real feedback IPC preserves accepted queue through response loss and same-profile restart', async ({
  feedbackTransport,
  page,
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  try {
    feedbackTransport.mode = 'response-lost';
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    await compose(page, 'harmless native response-loss decoy');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toContainText('Saved on this device');
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(
      'harmless native response-loss decoy'
    );
    const queued = JSON.parse(readFileSync(join(profile, 'pending-feedback.json'), 'utf8'));
    expect(queued).toHaveLength(1);
    expect(feedbackTransport.stored.size).toBe(1);
    const id = queued[0].submission_id;
    const restarted = await relaunchElectron(workspace.dir);
    await expect(restarted.locator('#root')).not.toBeEmpty();
    await expect
      .poll(() => JSON.parse(readFileSync(join(profile, 'pending-feedback.json'), 'utf8')).length)
      .toBe(0);
    expect(feedbackTransport.stored.size).toBe(1);
    expect(feedbackTransport.stored.has(id)).toBe(true);
    expect(feedbackTransport.posts).toBe(2);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native storage refusal retains editable draft and a later permitted retry succeeds', async ({
  feedbackTransport,
  page,
  electronApp,
}) => {
  try {
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));

    mkdirSync(join(profile, 'pending-feedback.json'));
    await compose(page, 'harmless native storage decoy');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toContainText(
      'Could not confirm a local save'
    );
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(
      'harmless native storage decoy'
    );
    expect(feedbackTransport.posts).toBe(0);

    rmdirSync(join(profile, 'pending-feedback.json'));
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByTestId('feedback-composer')).toBeHidden();
    expect(feedbackTransport.stored.size).toBe(1);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native malformed queue and capacity refuse without discarding earlier accepted work', async ({
  feedbackTransport,
  page,
  electronApp,
}) => {
  try {
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    const path = join(profile, 'pending-feedback.json');
    writeFileSync(path, 'harmless malformed queue evidence');
    await compose(page, 'harmless native capacity decoy');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toContainText('needs recovery');
    expect(readFileSync(path, 'utf8')).toBe('harmless malformed queue evidence');
    expect(feedbackTransport.posts).toBe(0);
    const accepted = Array.from({ length: 50 }, (_, i) => ({
      message: `harmless earlier item ${i}`,
      timestamp: '2026-10-14T20:00:00.000Z',
    }));
    writeFileSync(path, JSON.stringify(accepted));
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toContainText('full');
    expect(
      JSON.parse(readFileSync(path, 'utf8')).map((row: { message: string }) => row.message)
    ).toEqual(accepted.map((row) => row.message));
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(
      'harmless native capacity decoy'
    );
    expect(feedbackTransport.posts).toBe(0);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native permanent refusal retains draft and does not automatically retry at restart', async ({
  feedbackTransport,
  page,
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  try {
    feedbackTransport.mode = 'refused';
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    await compose(page, 'harmless native permanent-refusal decoy');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toContainText('refused');
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(
      'harmless native permanent-refusal decoy'
    );
    expect(feedbackTransport.posts).toBe(1);
    feedbackTransport.mode = 'accepted';
    await relaunchElectron(workspace.dir);
    expect(feedbackTransport.posts).toBe(1);
    expect(
      JSON.parse(readFileSync(join(profile, 'pending-feedback.json'), 'utf8'))[0].queue_state
    ).toBe('refused');
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native cancel prevents a late completion from closing a reopened newer draft', async ({
  feedbackTransport,
  page,
  electronApp,
}) => {
  try {
    feedbackTransport.mode = 'stall';
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    await compose(page, 'harmless native cancelled decoy');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => feedbackTransport.posts).toBe(1);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByTestId('feedback-composer')).toBeHidden();
    await compose(page, 'harmless native newer draft');
    await expect
      .poll(
        () =>
          JSON.parse(readFileSync(join(profile, 'pending-feedback.json'), 'utf8'))[0].queue_state
      )
      .toBe('held');
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(
      'harmless native newer draft'
    );
    expect(feedbackTransport.posts).toBe(1);
    expect(feedbackTransport.stored.size).toBe(0);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native cancellation reports refusal until the saved retry is held', async ({
  feedbackTransport,
  page,
  electronApp,
}) => {
  try {
    feedbackTransport.mode = 'transient';
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    const queuePath = join(profile, 'pending-feedback.json');
    const retainedQueuePath = join(profile, 'cancel-fixture-retained-feedback.json');
    const draft = 'harmless native cancellation refusal';
    const status = page.getByTestId('feedback-status');
    const reopen = () => page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    const cancel = () => page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await compose(page, draft);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(status).toContainText('Saved on this device');
    const original = readFileSync(queuePath);
    const [queued] = JSON.parse(original.toString('utf8'));
    const initialPosts = feedbackTransport.posts;
    expect(initialPosts).toBeGreaterThan(0);

    renameSync(queuePath, retainedQueuePath);
    let blocked = false;
    try {
      mkdirSync(queuePath);
      blocked = true;
      await cancel();
      await reopen();
      await expect(status).toHaveText(
        'Automatic retries could not be stopped. Your draft is kept.'
      );
      await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(draft);
      expect(readFileSync(retainedQueuePath)).toEqual(original);
      expect(feedbackTransport.posts).toBe(initialPosts);
    } finally {
      if (blocked) rmdirSync(queuePath);
      renameSync(retainedQueuePath, queuePath);
    }

    await cancel();
    await reopen();
    await expect(status).toHaveText(
      'Automatic retries stopped. The service may already have received it. Your draft is kept.'
    );
    expect(JSON.parse(readFileSync(queuePath, 'utf8'))).toMatchObject([
      { submission_id: queued.submission_id, message: draft, queue_state: 'held' },
    ]);
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(draft);
    expect(feedbackTransport.posts).toBe(initialPosts);
    expect(feedbackTransport.stored.size).toBe(0);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

for (const outcome of ['accepted', 'refused'] as const) {
  test(`native feedback startup drain preserves a concurrent queued draft when the earlier item is ${outcome}`, async ({
    feedbackTransport,
    page,
    electronApp,
    relaunchElectron,
    workspace,
  }, testInfo) => {
    const draftA = 'harmless feedback queued before restart';
    const draftB = 'harmless feedback queued during startup drain';
    const response = Promise.withResolvers<Mode>();
    const rendererBodyTiming = new FeedbackRendererBodyTiming();
    const events: Array<{ event: string; id: string; timeMs: number }> = [];
    const observe = (event: string, id: string) => {
      events.push({ event, id, timeMs: performance.now() });
    };
    try {
      const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
      const queuePath = join(profile, 'pending-feedback.json');
      const readQueue = (): Array<{
        submission_id: string;
        message: string;
        queue_state: string;
        attempt_count: number;
        backend_accepted_at_ms?: number;
      }> => JSON.parse(readFileSync(queuePath, 'utf8'));

      feedbackTransport.mode = 'transient';
      await compose(page, draftA);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByTestId('feedback-status')).toContainText('Saved on this device');
      const [first] = readQueue();
      expect(first).toMatchObject({ message: draftA, queue_state: 'pending', attempt_count: 1 });

      const heldPost = { message: draftA, response: response.promise, received: false, observe };
      feedbackTransport.heldPost = heldPost;
      const restartedApp = await rendererBodyTiming.duringRelaunch(page.url(), () =>
        relaunchElectron(workspace.dir, 'app')
      );
      const restarted = await restartedApp.firstWindow();
      await expect.poll(() => heldPost.received).toBe(true);
      await compose(restarted, draftB);
      await restarted.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(restarted.getByTestId('feedback-status')).toContainText('Saved on this device');

      const queued = readQueue();
      expect(queued).toHaveLength(2);
      expect(queued[0]).toMatchObject({
        submission_id: first.submission_id,
        message: draftA,
        queue_state: 'pending',
        attempt_count: 2,
      });
      const second = queued[1];
      expect(second).toMatchObject({ message: draftB, queue_state: 'pending', attempt_count: 1 });
      expect(second.submission_id).not.toBe(first.submission_id);
      expect(feedbackTransport.posts).toBe(3);
      expect(feedbackTransport.stored.size).toBe(0);

      observe('released', first.submission_id);
      response.resolve(outcome);
      await expect
        .poll(() => {
          const row = readQueue().find(
            ({ submission_id }) => submission_id === first.submission_id
          );
          return outcome === 'accepted'
            ? row === undefined || typeof row.backend_accepted_at_ms === 'number'
            : row?.queue_state === 'refused';
        })
        .toBe(true);
      expect(
        readQueue().find(({ submission_id }) => submission_id === second.submission_id)
      ).toEqual(second);

      delete feedbackTransport.heldPost;
      feedbackTransport.mode = 'accepted';
      await relaunchElectron(workspace.dir);
      await expect
        .poll(() => {
          const row = readQueue().find(
            ({ submission_id }) => submission_id === second.submission_id
          );
          return row === undefined || typeof row.backend_accepted_at_ms === 'number';
        })
        .toBe(true);
      expect(feedbackTransport.stored.get(second.submission_id)).toBe(draftB);
      expect(feedbackTransport.stored.get(first.submission_id)).toBe(
        outcome === 'accepted' ? draftA : undefined
      );
      expect(feedbackTransport.posts).toBe(4);
    } catch (error) {
      feedbackTransport.primary ??= { error };
      throw error;
    } finally {
      response.resolve('refused');
      await testInfo.attach('contained-feedback-response-timing', {
        body: Buffer.from(JSON.stringify(events)),
        contentType: 'application/json',
      });
      await rendererBodyTiming.attach(testInfo);
    }
  });
}

test('native feedback deadline closes a stalled request and retries the saved submission', async ({
  feedbackTransport,
  page,
  electronApp,
}) => {
  const draft = 'harmless feedback stalled by the contained service';
  try {
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    feedbackTransport.mode = 'stall';
    await compose(page, draft);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => feedbackTransport.posts).toBe(1);
    await expect(page.getByTestId('feedback-status')).toHaveText(
      'Saved on this device. Retry now, or DNAForge will retry at its next start.',
      { timeout: 18_000 }
    );
    await expect.poll(() => feedbackTransport.closedStalledResponses).toBe(1);
    await expect(page.getByRole('textbox', { name: 'Feedback message' })).toHaveValue(draft);
    const queue = JSON.parse(readFileSync(join(profile, 'pending-feedback.json'), 'utf8'));
    expect(queue).toMatchObject([{ message: draft, queue_state: 'pending', attempt_count: 1 }]);
    expect(feedbackTransport.stored.size).toBe(0);
    expect(feedbackTransport.posts).toBe(1);

    feedbackTransport.mode = 'accepted';
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByTestId('feedback-composer')).toBeHidden();
    expect(feedbackTransport.posts).toBe(2);
    expect([...feedbackTransport.stored]).toEqual([[queue[0].submission_id, draft]]);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native feedback rate limit preserves the draft and retries the same submission', async ({
  feedbackTransport,
  page,
  electronApp,
}) => {
  const draft = 'harmless feedback rate limited by the contained service';
  try {
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    feedbackTransport.mode = 'rate-limited';
    await compose(page, draft);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toHaveText(
      'Saved on this device. Retry now, or DNAForge will retry at its next start.'
    );
    const message = page.getByRole('textbox', { name: 'Feedback message' });
    await expect(message).toBeEditable();
    await expect(message).toHaveValue(draft);
    const queue = JSON.parse(readFileSync(join(profile, 'pending-feedback.json'), 'utf8'));
    expect(queue).toMatchObject([
      {
        submission_id: expect.any(String),
        message: draft,
        queue_state: 'pending',
        attempt_count: 1,
      },
    ]);
    expect(feedbackTransport.posts).toBe(1);
    expect(feedbackTransport.stored.size).toBe(0);

    feedbackTransport.mode = 'accepted';
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByTestId('feedback-composer')).toBeHidden();
    expect(feedbackTransport.posts).toBe(2);
    expect([...feedbackTransport.stored]).toEqual([[queue[0].submission_id, draft]]);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  }
});

test('native feedback acceptance keeps a newer edit in the same composer', async ({
  feedbackTransport,
  page,
}) => {
  const earlier = 'harmless feedback waiting for acceptance';
  const newer = 'harmless feedback edited before acceptance';
  const response = Promise.withResolvers<Mode>();
  try {
    const heldPost = { message: earlier, response: response.promise, received: false };
    feedbackTransport.heldPost = heldPost;
    await compose(page, earlier);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => heldPost.received).toBe(true);
    expect(feedbackTransport.stored.size).toBe(0);

    const draft = page.getByRole('textbox', { name: 'Feedback message' });
    await draft.fill(newer);
    response.resolve('accepted');
    await expect(page.getByTestId('feedback-status')).toHaveText(
      'Earlier feedback received. Your newer draft is kept.'
    );
    await expect(draft).toHaveValue(newer);
    expect([...feedbackTransport.stored.values()]).toEqual([earlier]);
    expect(feedbackTransport.posts).toBe(1);

    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByTestId('feedback-composer')).toBeHidden();
    expect([...feedbackTransport.stored.values()]).toEqual([earlier, newer]);
    expect(feedbackTransport.posts).toBe(2);
  } catch (error) {
    feedbackTransport.primary ??= { error };
    throw error;
  } finally {
    response.resolve('refused');
  }
});

interface StartupQueueEntry {
  submission_id: string;
  message: string;
  queue_state: string;
  attempt_count: number;
  app_version?: string;
  platform_info?: string;
  backend_accepted_at_ms?: number;
}

const startupTerminalTest = test.extend({ startupMode: 'empty-e2e' as const });

for (const outcome of ['accepted', 'refused'] as const) {
  startupTerminalTest(
    `native feedback relaunch settles a saved draft as ${outcome} before the next Send`,
    async ({ feedbackTransport, electronApp, relaunchElectron }, testInfo) => {
      const earlier = 'harmless feedback saved before relaunch';
      const later = 'harmless feedback saved after relaunch';
      const wire: Array<{ event: string; id: string; timeMs: number }> = [];
      const readback: {
        attempt?: StartupQueueEntry;
        failure?: { error: unknown };
      } = {};
      try {
        const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
        const queuePath = join(profile, 'pending-feedback.json');
        const readQueue = (): StartupQueueEntry[] => JSON.parse(readFileSync(queuePath, 'utf8'));
        const findRow = (id: string) => readQueue().find((row) => row.submission_id === id);
        const wasAccepted = (id: string) => {
          const row = findRow(id);
          return row === undefined || typeof row.backend_accepted_at_ms === 'number';
        };
        const send = async (page: import('@playwright/test').Page, draft: string) => {
          await compose(page, draft);
          await page.getByRole('button', { name: 'Send', exact: true }).click();
          await expect(page.getByTestId('feedback-status')).toContainText('Saved on this device');
        };

        feedbackTransport.mode = 'transient';
        await send(await electronApp.firstWindow(), earlier);
        const initial = readQueue();
        expect(initial).toHaveLength(1);
        const [first] = initial;
        expect(first).toMatchObject({
          message: earlier,
          queue_state: 'pending',
          attempt_count: 1,
        });
        expect(feedbackTransport.posts).toBe(1);
        expect(feedbackTransport.stored.size).toBe(0);

        feedbackTransport.heldPost = {
          message: earlier,
          response: Promise.resolve(outcome),
          received: false,
          observe(event, id) {
            wire.push({ event, id, timeMs: performance.now() });
            if (event !== 'received') return;
            try {
              readback.attempt = findRow(id);
            } catch (error) {
              readback.failure = { error };
            }
          },
        };
        const restarted = await relaunchElectron(undefined, 'app');
        await expect
          .poll(() => wire.map(({ event, id }) => ({ event, id })))
          .toEqual([
            { event: 'received', id: first.submission_id },
            { event: 'finished', id: first.submission_id },
          ]);
        if (readback.failure) throw readback.failure.error;
        expect(readback.attempt).toMatchObject({
          submission_id: first.submission_id,
          message: earlier,
          queue_state: 'pending',
          attempt_count: 2,
        });

        await expect
          .poll(() =>
            outcome === 'accepted'
              ? wasAccepted(first.submission_id)
              : findRow(first.submission_id)?.queue_state === 'refused'
          )
          .toBe(true);
        expect(feedbackTransport.posts).toBe(2);
        expect(feedbackTransport.stored.get(first.submission_id)).toBe(
          outcome === 'accepted' ? earlier : undefined
        );
        delete feedbackTransport.heldPost;

        await send(await restarted.firstWindow(), later);
        const pending = readQueue().filter(({ queue_state }) => queue_state === 'pending');
        expect(pending).toHaveLength(1);
        const [second] = pending;
        expect(second).toMatchObject({
          message: later,
          queue_state: 'pending',
          attempt_count: 1,
        });
        expect(second.submission_id).not.toBe(first.submission_id);
        expect(feedbackTransport.stored.has(second.submission_id)).toBe(false);
        expect(feedbackTransport.posts).toBe(3);

        feedbackTransport.mode = 'accepted';
        await relaunchElectron();
        await expect.poll(() => wasAccepted(second.submission_id)).toBe(true);
        expect(feedbackTransport.stored.get(second.submission_id)).toBe(later);
        expect(feedbackTransport.stored.get(first.submission_id)).toBe(
          outcome === 'accepted' ? earlier : undefined
        );
        expect(feedbackTransport.posts).toBe(4);
      } catch (error) {
        feedbackTransport.primary ??= { error };
        throw error;
      } finally {
        await testInfo.attach('contained-feedback-startup-response-timing', {
          body: Buffer.from(JSON.stringify(wire)),
          contentType: 'application/json',
        });
      }
    }
  );
}

for (const outcome of ['accepted', 'refused'] as const) {
  startupTerminalTest(
    `native feedback ready window preserves the newer draft when the earlier send is ${outcome}`,
    async ({ feedbackTransport, electronApp, relaunchElectron }, testInfo) => {
      const earlier = 'harmless feedback saved before the earlier retry';
      const later = 'harmless feedback saved during the earlier retry';
      const outcomeToReturn = Promise.withResolvers<Mode>();
      const wire: Array<{ event: string; id: string; timeMs: number }> = [];
      const observe = (event: string, id: string) =>
        wire.push({ event, id, timeMs: performance.now() });
      try {
        const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
        const queuePath = join(profile, 'pending-feedback.json');
        const readQueue = (): StartupQueueEntry[] => JSON.parse(readFileSync(queuePath, 'utf8'));
        const page = await electronApp.firstWindow();
        feedbackTransport.mode = 'transient';
        await compose(page, earlier);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(page.getByTestId('feedback-status')).toContainText('Saved on this device');
        const initial = readQueue();
        expect(initial).toHaveLength(1);
        const [first] = initial;
        expect(first).toMatchObject({ message: earlier, queue_state: 'pending', attempt_count: 1 });
        expect(feedbackTransport.posts).toBe(1);

        const held = {
          message: earlier,
          response: outcomeToReturn.promise,
          received: false,
          observe,
        };
        feedbackTransport.heldPost = held;
        const retry = page.evaluate((payload) => window.electronAPI.feedback.send(payload), {
          submission_id: first.submission_id,
          message: first.message,
          app_version: first.app_version,
          platform_info: first.platform_info,
        });
        void retry.catch(() => undefined);
        await expect.poll(() => held.received).toBe(true);

        await page.getByRole('textbox', { name: 'Feedback message' }).fill(later);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(page.getByTestId('feedback-status')).toContainText('Saved on this device');
        const queued = readQueue();
        expect(queued).toHaveLength(2);
        expect(queued[0]).toMatchObject({
          submission_id: first.submission_id,
          message: earlier,
          queue_state: 'pending',
          attempt_count: 2,
        });
        const second = queued[1];
        expect(second).toMatchObject({ message: later, queue_state: 'pending', attempt_count: 1 });
        expect(second.submission_id).not.toBe(first.submission_id);
        expect(feedbackTransport.posts).toBe(3);
        expect(feedbackTransport.stored.size).toBe(0);
        expect(wire.map(({ event, id }) => ({ event, id }))).toEqual([
          { event: 'received', id: first.submission_id },
        ]);

        observe('released', first.submission_id);
        outcomeToReturn.resolve(outcome);
        expect(await retry).toMatchObject(
          outcome === 'accepted'
            ? { success: true, submission_id: first.submission_id }
            : { success: false, error: 'permanent_refusal', submission_id: first.submission_id }
        );
        await expect
          .poll(() => wire.map(({ event }) => event))
          .toEqual(['received', 'released', 'finished']);
        const settledFirst = readQueue().find(
          ({ submission_id }) => submission_id === first.submission_id
        );
        if (outcome === 'accepted') {
          expect(
            settledFirst === undefined || typeof settledFirst.backend_accepted_at_ms === 'number'
          ).toBe(true);
        } else {
          expect(settledFirst?.queue_state).toBe('refused');
        }
        expect(
          readQueue().find(({ submission_id }) => submission_id === second.submission_id)
        ).toEqual(second);

        delete feedbackTransport.heldPost;
        feedbackTransport.mode = 'accepted';
        await relaunchElectron();
        await expect
          .poll(() => {
            const row = readQueue().find(
              ({ submission_id }) => submission_id === second.submission_id
            );
            return row === undefined || typeof row.backend_accepted_at_ms === 'number';
          })
          .toBe(true);
        expect(feedbackTransport.stored.get(second.submission_id)).toBe(later);
        expect(feedbackTransport.stored.get(first.submission_id)).toBe(
          outcome === 'accepted' ? earlier : undefined
        );
        expect(feedbackTransport.posts).toBe(4);
      } catch (error) {
        feedbackTransport.primary ??= { error };
        throw error;
      } finally {
        outcomeToReturn.resolve('refused');
        await testInfo.attach('contained-feedback-ready-window-response-timing', {
          body: Buffer.from(JSON.stringify(wire)),
          contentType: 'application/json',
        });
      }
    }
  );
}
