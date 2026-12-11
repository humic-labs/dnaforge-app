// @electron-lane macos-gpu
import { jsonAttachment } from '../helpers/test-attachments';
import { createJobTelemetry, enableJobTelemetry } from './helpers/job-telemetry';
import type { ConsoleMessage, Page, Request, Response } from '@playwright/test';

import { expect, test as electronTest } from './electron-fixtures';
import {
  AGENT_JOB_PROBE_PROMPT,
  createCapabilityCodexFixture,
} from './fixtures/agent-capability-codex';

type ContractProbeFixture = { contractProbeEnvironment: void };

const PROMPT = AGENT_JOB_PROBE_PROMPT;

const test = electronTest.extend<ContractProbeFixture>({
  contractProbeEnvironment: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const previous = process.env.DNAFORGE_MCP_CONTRACT_PROBE;
      process.env.DNAFORGE_MCP_CONTRACT_PROBE = '1';
      try {
        await use();
      } finally {
        if (previous === undefined) delete process.env.DNAFORGE_MCP_CONTRACT_PROBE;
        else process.env.DNAFORGE_MCP_CONTRACT_PROBE = previous;
      }
    },
    { auto: true },
  ],
});

test.use({ sidecarOwnership: 'electron' });

const jobsTelemetry = createJobTelemetry();
test.beforeAll(jobsTelemetry.start);
test.afterAll(jobsTelemetry.stop);

interface JourneyErrors {
  readonly page: string[];
  readonly console: string[];
  readonly agentJobResponses: string[];
  readonly acknowledgedEmptyStops: string[];
}

interface J2AgentRead {
  captured: boolean;
  capturedState: string | null;
  released: boolean;
  stopAcknowledged: boolean;
  newerTerminal: boolean;
  stopReturned: boolean;
  postReleaseRead: boolean;
  release: () => void;
  restore: () => void;
  arm: () => void;
}

async function holdJ2AgentCollection(page: Page, jobId: string) {
  await page.evaluate((jobId) => {
    const host = window as unknown as { __e2e3377AgentRead?: J2AgentRead };
    const originalFetch = window.fetch;
    let release!: () => void;
    const gate = new Promise<void>((yes) => {
      release = yes;
    });
    let selected = false;
    let observer: MutationObserver | null = null;
    const control: J2AgentRead = {
      captured: false,
      capturedState: null,
      released: false,
      stopAcknowledged: false,
      newerTerminal: false,
      stopReturned: false,
      postReleaseRead: false,
      release,
      arm: () => {
        const check = () => {
          const buttons = document.querySelectorAll(
            `[data-testid="job-row-agent-action:${jobId}"] button`
          );
          control.stopReturned ||= Array.from(buttons).some(
            (button) => (button.getAttribute('aria-label') ?? button.textContent)?.trim() === 'Stop'
          );
        };
        observer = new MutationObserver(check);
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        check();
      },
      restore: () => {
        release();
        observer?.disconnect();
        window.fetch = originalFetch;
        delete host.__e2e3377AgentRead;
      },
    };
    host.__e2e3377AgentRead = control;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        window.location.href
      );
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const collection = method === 'GET' && url.pathname === '/operations/agent-jobs';
      const capture = collection && !selected;
      if (capture) selected = true;
      const startedAfterAck = control.stopAcknowledged;
      const startedAfterRelease = control.released;
      const response = await originalFetch(input, init);
      if (
        method === 'DELETE' &&
        url.pathname === `/operations/agent-jobs/${encodeURIComponent(jobId)}` &&
        response.status === 204
      )
        control.stopAcknowledged = true;
      if (collection && response.status === 200) {
        if (startedAfterRelease) control.postReleaseRead = true;
        const payload = (await response.clone().json()) as {
          jobs: Array<{ id: string; state: string }>;
        };
        const job = payload.jobs.find((entry) => entry.id === jobId);
        if (capture) {
          control.capturedState = job?.state ?? null;
          control.captured = true;
          await gate;
          control.released = true;
        } else if (startedAfterAck && job?.state === 'canceled') control.newerTerminal = true;
      }
      return response;
    };
  }, jobId);
}

async function j2AgentState(page: Page) {
  return page.evaluate(() => {
    const value = (window as unknown as { __e2e3377AgentRead?: J2AgentRead }).__e2e3377AgentRead;
    if (!value) throw new Error('J2 agent read control missing');
    return {
      captured: value.captured,
      capturedState: value.capturedState,
      released: value.released,
      stopAcknowledged: value.stopAcknowledged,
      newerTerminal: value.newerTerminal,
      stopReturned: value.stopReturned,
      postReleaseRead: value.postReleaseRead,
    };
  });
}

function observe(page: Page, errors: JourneyErrors): () => void {
  const acknowledgedStops = new WeakSet<Request>();
  const onPageError = (error: Error) => errors.page.push(error.message);
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === 'error') errors.console.push(message.text());
  };
  const onResponse = (response: Response) => {
    const path = new URL(response.url()).pathname;
    if (
      path.startsWith('/operations/agent-jobs/') &&
      response.request().method() === 'DELETE' &&
      response.status() === 204
    ) {
      acknowledgedStops.add(response.request());
    }
    if (path.includes('/operations/agent-jobs') && response.status() >= 400) {
      errors.agentJobResponses.push(`${response.status()} ${response.request().method()} ${path}`);
    }
  };
  const onRequestFailed = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/operations/agent-jobs')) {
      if (request.failure()?.errorText === 'net::ERR_ABORTED' && acknowledgedStops.has(request)) {
        errors.acknowledgedEmptyStops.push(`${request.method()} ${path}: HTTP 204`);
        return;
      }
      errors.agentJobResponses.push(`${request.failure()?.errorText} ${request.method()} ${path}`);
    }
  };
  page.on('pageerror', onPageError);
  page.on('console', onConsole);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  return () => {
    page.off('pageerror', onPageError);
    page.off('console', onConsole);
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
  };
}

async function openChat(page: Page): Promise<void> {
  const fullChat = page.getByTestId('full-chat-view');
  await expect(async () => {
    if (!(await fullChat.isVisible().catch(() => false))) {
      await page.getByTestId('ai-tools-button').click({ timeout: 5_000 });
    }
    await expect(fullChat).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('model-selector-button')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 20_000 });
}

async function selectCodex(page: Page): Promise<void> {
  await page.getByTestId('model-selector-button').click();
  const option = page.getByTestId('chat-assistant-route-option-codex-cli');
  await expect(option).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
  await option.click();
  await expect(page.getByTestId('chat-cli-secondary-options')).toBeVisible({ timeout: 20_000 });
}

async function openJobs(page: Page) {
  const jobs = page.getByTestId('jobs-sidebar');
  if (!(await jobs.isVisible())) await page.getByTestId('jobs-button').click();
  await expect(jobs).toBeVisible();
  return jobs;
}

test.describe('in-app agent long-running Jobs journey', () => {
  let codex: ReturnType<typeof createCapabilityCodexFixture>;
  let originalCodexPath: string | undefined;
  let originalCodexHome: string | undefined;

  test.beforeAll(() => {
    codex = createCapabilityCodexFixture({ agentJobProbe: true });
    originalCodexPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    process.env.DNAFORGE_CODEX_PATH = codex.executablePath;
    process.env.CODEX_HOME = codex.codexHomeDirectory;
  });

  test.afterAll(() => {
    if (originalCodexPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalCodexPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    codex.cleanup();
  });

  test('@tripwire a chat-started long-running agent tool appears once, stops, and persists', async ({
    page,
    relaunchElectron,
  }) => {
    test.setTimeout(2 * 60_000);
    const errors: JourneyErrors = {
      page: [],
      console: [],
      agentJobResponses: [],
      acknowledgedEmptyStops: [],
    };
    const stopObservingInitialPage = observe(page, errors);
    await enableJobTelemetry(page);
    const j1After = jobsTelemetry.collector.cursor();
    const j1TrafficAfter = jobsTelemetry.collector.trafficCursor();

    await openChat(page);
    await selectCodex(page);
    await page.getByTestId('ai-input').fill(PROMPT);
    await page.getByTestId('ai-input').press('Enter');

    const userInvocations = () =>
      codex
        .readInvocations()
        .filter(
          (turn) =>
            turn.prompt.includes(PROMPT) &&
            turn.config !== null &&
            typeof turn.config === 'object' &&
            'mcp_servers' in turn.config
        );
    await expect.poll(userInvocations, { timeout: 20_000 }).toHaveLength(1);
    expect(userInvocations()[0]).toMatchObject({ prompt: expect.stringContaining(PROMPT) });
    await expect
      .poll(() => codex.readOperations().find((entry) => entry.method === 'agent-job-admitted'), {
        timeout: 30_000,
      })
      .toEqual(
        expect.objectContaining({
          method: 'agent-job-admitted',
          params: expect.objectContaining({
            jobId: expect.any(String),
            identity: 'local-in-app-chat',
            turnId: expect.any(String),
            capabilities: expect.arrayContaining(['debug.echo']),
          }),
        })
      );
    const admitted = codex.readOperations().find((entry) => entry.method === 'agent-job-admitted');
    const jobId = admitted?.params.jobId;
    if (typeof jobId !== 'string') throw new Error('The in-app agent did not record a job id.');

    const jobs = await openJobs(page);
    const row = jobs.getByTestId(`job-row-agent-action:${jobId}`);
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row).toContainText('echo');
    await expect(row).toContainText('Running');
    await expect(row).toContainText('In-app Strider');
    await expect(row.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: /Show details for echo/ }).click();
    await expect(row).toContainText('Durable admission; owner loss is reported as interrupted');
    await expect(row).toContainText('Agent job');

    await holdJ2AgentCollection(page, jobId);
    try {
      await expect
        .poll(async () => (await j2AgentState(page)).captured, { timeout: 15_000 })
        .toBe(true);
      expect(['queued', 'running']).toContain((await j2AgentState(page)).capturedState);

      const cancelResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'DELETE' &&
          url.pathname === `/operations/agent-jobs/${encodeURIComponent(jobId)}`
        );
      });
      await row.getByRole('button', { name: 'Stop', exact: true }).click();
      expect((await cancelResponse).status()).toBe(204);
      await expect(row).toContainText('Cancelled');
      await expect(row.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
      await expect(row).toHaveCount(1);

      await expect
        .poll(async () => (await j2AgentState(page)).newerTerminal, { timeout: 15_000 })
        .toBe(true);
      await page.evaluate(() => {
        const held = (window as unknown as { __e2e3377AgentRead?: J2AgentRead }).__e2e3377AgentRead;
        held?.arm();
        held?.release();
      });
      await expect.poll(async () => (await j2AgentState(page)).released).toBe(true);

      await expect
        .poll(async () => (await j2AgentState(page)).postReleaseRead, { timeout: 15_000 })
        .toBe(true);
      await page.evaluate(() => new Promise<void>((yes) => requestAnimationFrame(() => yes())));

      await expect(page.getByTestId('assistant-message').last()).toContainText(
        'Long-running agent tool ended as canceled.',
        { timeout: 30_000 }
      );
      await expect(page.getByTestId('assistant-message').last()).not.toContainText(jobId);
      await expect
        .poll(() => codex.readOperations().find((entry) => entry.method === 'agent-job-finished'), {
          timeout: 20_000,
        })
        .toEqual(
          expect.objectContaining({
            params: expect.objectContaining({ jobId, status: 'canceled' }),
          })
        );

      expect((await j2AgentState(page)).stopReturned).toBe(false);
    } finally {
      await page.evaluate(() =>
        (window as unknown as { __e2e3377AgentRead?: J2AgentRead }).__e2e3377AgentRead?.restore()
      );
    }

    const stopAck = await jobsTelemetry.waitForEvent('stop', 'request', 'stop_accepted', j1After);
    expect(stopAck.properties).toMatchObject({
      jobs_authority: 'owner_ack',
      jobs_owner: 'agent-action',
      jobs_context_basis: 'intent_snapshot',
    });
    const stopRecord = await jobsTelemetry.waitForEvent(
      'stop',
      'record',
      'terminal_cancelled',
      j1After,
      stopAck.properties?.operation_id
    );
    expect(stopRecord.properties).toMatchObject({
      jobs_authority: 'owner_record',
      jobs_freshness: 'current',
      jobs_execution_state: 'cancelled',
    });
    expect(stopRecord.properties?.operation_id).not.toBe(jobId);
    jobsTelemetry.expectOnce(j1After, stopAck.properties?.operation_id);
    expect(
      jobsTelemetry.collector.findLeaks([jobId, PROMPT], {
        after: j1After,
        trafficAfter: j1TrafficAfter,
      })
    ).toEqual([]);

    stopObservingInitialPage();
    page = await relaunchElectron();
    await enableJobTelemetry(page);
    observe(page, errors);
    const restartedJobs = await openJobs(page);
    const restartedRow = restartedJobs.getByTestId(`job-row-agent-action:${jobId}`);
    await expect(restartedRow).toBeVisible({ timeout: 30_000 });
    await expect(restartedRow).toContainText('echo');
    await expect(restartedRow).toContainText('Cancelled');
    await expect(restartedRow).toContainText('In-app Strider');
    await expect(restartedRow.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await expect(restartedRow).toHaveCount(1);
    await expect(
      restartedJobs.locator('[data-testid^="job-row-"]').filter({ hasText: 'echo' })
    ).toHaveCount(1);
    expect(userInvocations()).toHaveLength(1);

    await test
      .info()
      .attach('acknowledged-empty-stop-responses', jsonAttachment(errors.acknowledgedEmptyStops));
    expect(errors.agentJobResponses).toEqual([]);
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);

    expect(
      jobsTelemetry.collector.findLeaks([jobId, PROMPT], {
        after: j1After,
        trafficAfter: j1TrafficAfter,
      })
    ).toEqual([]);
  });
});
