// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsoleMessage, Page, Request, Response } from '@playwright/test';

import { test, expect, fileTreeItemByName } from './electron-fixtures';
import {
  userMessage,
  userMessageValue,
  userMessageWithValues,
} from '../../packages/core/user-messages/src/index';

const PROVIDER_SUMMARIES = {
  tamarind: 'Protein and molecular modeling tools.',
  boltz: 'Protein structure and binding prediction.',
  'nvidia-nim': 'Biology models hosted by NVIDIA.',
  subseq: 'Protein analysis with pay-as-you-go compute.',
  replicate:
    'Optional advanced connection for a pinned Replicate model version. Protocol-tested; not yet live-qualified in DNAForge. A Replicate account is not required to use Jobs.',
};

const PROVIDERS = ['tamarind', 'boltz', 'nvidia-nim', 'subseq', 'replicate'] as const;
const STRUCTURE_PROVIDERS = ['tamarind', 'boltz', 'nvidia-nim', 'subseq'] as const;
const MALFORMED_KEY = 'not a real key';
const UBIQUITIN = 'MQIFVKTLTGKTITLEVEPSDTIENVKAKIQDKEGIPPDQQRLIFAGKQLEDGRTLSDYNIQKESTLHLVLRLRGG';

test.use({ sidecarOwnership: 'electron' });

test.describe('Compute integrations — keyless provider boundary', () => {
  test('lists providers, discloses billing, refuses a malformed key without saving it', async ({
    page,
  }) => {
    const workflowErrors: string[] = [];
    page.on('pageerror', (error) => workflowErrors.push(error.message));
    page.on('response', (response) => {
      if (response.url().includes('/compute/') && response.status() >= 400) {
        workflowErrors.push(`${response.status()} ${response.url()}`);
      }
    });
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav-integrations').click();
    await expect(page.getByTestId('compute-integrations')).toBeVisible({ timeout: 30_000 });
    for (const id of PROVIDERS) {
      const card = page.getByTestId(`compute-provider-card-${id}`);
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card.getByTestId('compute-provider-status')).toHaveText('Not connected');
      await expect(card.getByText(PROVIDER_SUMMARIES[id], { exact: true })).toHaveCount(0);
      await expect(card.getByTestId('compute-provider-details')).toBeHidden();
      expect(await card.innerText()).not.toMatch(
        /Key stored|last verified|This sends|This uploads/i
      );
    }

    const boltz = page.getByTestId('compute-provider-card-boltz');
    for (const [id, connection] of [
      ['boltz', 'Provider API'],
      ['tamarind', 'Provider MCP server'],
    ]) {
      const card = page.getByTestId(`compute-provider-card-${id}`);
      await card.locator('summary').click();
      await expect(card.getByText(connection, { exact: true })).toBeVisible();
      await expect(card.getByRole('link', { name: 'Documentation' })).toHaveAttribute(
        'href',
        /^https:\/\//
      );
      await card.locator('summary').click();
      await expect(card.getByTestId('compute-provider-details')).toBeHidden();
    }
    await boltz.getByRole('button', { name: 'Connect' }).click();
    const dialog = page.getByTestId('connect-compute-dialog');
    const disclosure = dialog.getByTestId('connect-compute-disclosure');
    await expect(disclosure).toContainText('Boltz');
    await expect(disclosure).toContainText(/bill/i);
    const input = dialog.getByTestId('connect-compute-key-input');
    await expect(input).toHaveAttribute('type', 'password');

    await input.fill(MALFORMED_KEY);
    await dialog.getByTestId('connect-compute-submit').click();
    const failure = dialog.getByTestId('connect-compute-failure');
    await expect(failure).toHaveText(
      userMessageWithValues('compute.bad_key_format', { provider: userMessageValue('Boltz') }),
      { timeout: 20_000 }
    );
    await expect(failure).not.toContainText(userMessage('operation.failed'));

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(boltz.getByTestId('compute-provider-status')).toHaveText('Not connected');
    await expect(page.getByTestId('compute-jobs-panel')).toBeVisible();

    const pageText = await page.evaluate(() => document.body.innerText);
    expect(pageText).not.toContain(MALFORMED_KEY);
    expect(workflowErrors).toEqual([]);
  });

  test('a protein offers Predict Structure from its tab and right-click, and asks to connect first', async ({
    page,
    workspace,
  }) => {
    const fileName = 'ubiquitin-predict.faa';
    const proteinPath = join(workspace.dir, fileName);
    writeFileSync(proteinPath, `>ubiquitin\n${UBIQUITIN}\n`);
    await announceWorkspaceFile(page, workspace.dir, proteinPath);
    const row = fileTreeItemByName(page, fileName).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    const source = { path: proteinPath, workspaceRoot: workspace.dir };
    let revision = '';
    await expect
      .poll(
        async () => {
          revision = await page.evaluate(
            (input) =>
              window.electronAPI.db.getFastaKindAuthority(input).then(
                (authority) => authority.revision,
                (error: unknown) => {
                  if (String(error).includes('FASTA_KIND_BINDING_UNAVAILABLE')) return '';
                  throw error;
                }
              ),
            source
          );
          return revision;
        },
        { timeout: 30_000 }
      )
      .toMatch(/^[a-f0-9]{64}$/u);
    const declared = await page.evaluate((input) => window.electronAPI.db.classifyFasta(input), {
      ...source,
      kind: 'protein' as const,
      expectedRevision: revision,
    });
    expect(declared).toMatchObject({ status: 'declared', kind: 'protein' });
    await row.dblclick();
    const tab = page.getByTestId('protein-sequence-tab');
    await expect(tab).toBeVisible({ timeout: 30_000 });

    await tab.getByTestId('protein-predict-structure').click();
    const dialog = page.getByTestId('predict-structure-dialog');
    await expect(dialog.getByTestId('predict-structure-target')).toContainText(
      `${UBIQUITIN.length} residues`
    );
    for (const id of STRUCTURE_PROVIDERS) {
      await expect(dialog.getByTestId(`predict-structure-connect-${id}`)).toBeVisible({
        timeout: 30_000,
      });
    }
    await expect(dialog.getByTestId('predict-structure-needs-provider')).toBeVisible();
    await expect(dialog.getByTestId('predict-structure-submit')).toBeDisabled();

    await dialog.getByTestId('predict-structure-connect-boltz').click();
    const connect = page.getByTestId('connect-compute-dialog');
    await expect(connect.getByTestId('connect-compute-disclosure')).toContainText('Boltz');
    await connect.getByRole('button', { name: 'Close' }).click();
    await expect(connect).toBeHidden();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    await tab.getByTestId('protein-residue-track').click({ button: 'right' });
    await page.getByTestId('protein-menu-predict-structure').click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });

  test('the job-completion channel is exposed through preload, and an unlisted one is not', async ({
    page,
  }) => {
    const subscribed = await page.evaluate(() => {
      const api = (
        window as unknown as {
          electronAPI: { on: (channel: string, cb: (...args: unknown[]) => void) => () => void };
        }
      ).electronAPI;
      const dispose = api.on('compute:jobTerminal', () => undefined);
      const isFunction = typeof dispose === 'function';
      dispose();
      return isFunction;
    });
    expect(subscribed, 'preload must expose compute:jobTerminal').toBe(true);

    const refusal = await page.evaluate(() => {
      const api = (
        window as unknown as {
          electronAPI: { on: (channel: string, cb: (...args: unknown[]) => void) => () => void };
        }
      ).electronAPI;
      try {
        api.on('compute:notAChannel', () => undefined);
        return 'allowed';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(refusal, 'the allow-list must still refuse an unlisted channel').toContain(
      'not allowed'
    );
  });

  test('installs, persists, validates key entry, and removes a user-owned Runpod endpoint', async ({
    page,
    relaunchElectron,
  }) => {
    test.setTimeout(3 * 60_000);
    const errors: string[] = [];
    const restartInterruptions: string[] = [];
    let restartingEndpoint = false;
    const observe = (observedPage: Page) => {
      const onPageError = (error: Error) => errors.push(error.message);
      const onConsole = (message: ConsoleMessage) => {
        if (message.type() !== 'error') return;
        const text = `${message.text()} [${message.location().url}]`;
        const url = message.location().url;
        if (restartingEndpoint && /^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
          const path = new URL(url).pathname;
          if (
            (path === '/operations/events' &&
              message.text() === 'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING') ||
            (path === '/toolbox/status' &&
              message.text() === 'Failed to load resource: net::ERR_BLOCKED_BY_CLIENT')
          ) {
            restartInterruptions.push(text);
            return;
          }
        }
        errors.push(text);
      };
      const onResponse = (response: Response) => {
        const path = new URL(response.url()).pathname;
        if (path.startsWith('/compute/') && response.status() >= 400) {
          errors.push(`${response.status()} ${response.request().method()} ${path}`);
        }
      };
      const onRequestFailed = (request: Request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/compute/')) {
          errors.push(`${request.failure()?.errorText} ${request.method()} ${path}`);
        }
      };
      observedPage.on('pageerror', onPageError);
      observedPage.on('console', onConsole);
      observedPage.on('response', onResponse);
      observedPage.on('requestfailed', onRequestFailed);
      return () => {
        observedPage.off('pageerror', onPageError);
        observedPage.off('console', onConsole);
        observedPage.off('response', onResponse);
        observedPage.off('requestfailed', onRequestFailed);
      };
    };
    let stopObserving = observe(page);
    const expectReadyService = async () => {
      await expect
        .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()))
        .toBe('ready');
    };
    const openIntegrations = async () => {
      await page.getByTestId('settings-button').click();
      await page.getByTestId('settings-nav-integrations').click();
      await expect(page.getByTestId('compute-integrations')).toBeVisible({ timeout: 30_000 });
    };

    await openIntegrations();
    await page.getByRole('button', { name: 'Add endpoint' }).click();
    const add = page.getByRole('dialog', { name: 'Add compute endpoint' });
    await expect(add).toContainText('not live-qualified');
    await add.getByLabel('Endpoint name').fill('E2E Runpod');
    await add.getByLabel('Runpod endpoint ID').fill('e2etest');
    restartingEndpoint = true;
    await add.getByRole('button', { name: 'Install endpoint' }).click();

    const connect = page.getByTestId('connect-compute-dialog');
    await expect(connect).toBeVisible({ timeout: 90_000 });
    await expectReadyService();
    restartingEndpoint = false;
    await expect(connect).toContainText('Connect E2E Runpod');
    await expect(connect.getByTestId('connect-compute-disclosure')).toContainText(/Runpod/);
    await connect.getByRole('button', { name: 'Close' }).click();
    let card = page.getByTestId('compute-provider-card-runpod-e2etest');
    await expect(card).toBeVisible();
    await expect(card).not.toContainText('not yet live-qualified');
    await card.locator('summary').click();
    await expect(card.getByTestId('compute-provider-driver')).toContainText('Async HTTP');

    stopObserving();
    page = await relaunchElectron();
    stopObserving = observe(page);
    await openIntegrations();
    await expectReadyService();
    card = page.getByTestId('compute-provider-card-runpod-e2etest');
    await expect(card).toBeVisible({ timeout: 30_000 });

    await card.getByRole('button', { name: 'Connect' }).click();
    const persistedConnect = page.getByTestId('connect-compute-dialog');
    await persistedConnect.getByTestId('connect-compute-key-input').fill(MALFORMED_KEY);
    await persistedConnect.getByTestId('connect-compute-submit').click();
    await expect(persistedConnect.getByTestId('connect-compute-failure')).toContainText(
      userMessageWithValues('compute.bad_key_format', { provider: userMessageValue('E2E Runpod') })
    );
    await persistedConnect.getByRole('button', { name: 'Cancel' }).click();

    await card.locator('summary').click();
    await card.getByRole('button', { name: 'Remove endpoint' }).click();
    restartingEndpoint = true;
    await card.getByRole('button', { name: 'Confirm remove' }).click();
    await expect(card).toHaveCount(0, { timeout: 90_000 });
    await expectReadyService();
    restartingEndpoint = false;

    stopObserving();
    page = await relaunchElectron();
    stopObserving = observe(page);
    await openIntegrations();
    await expectReadyService();
    await expect(page.getByTestId('compute-provider-card-runpod-e2etest')).toHaveCount(0);
    await expect(
      page.getByTestId('compute-provider-card-nvidia-nim').getByRole('button', {
        name: 'Remove endpoint',
      })
    ).toHaveCount(0);
    await test
      .info()
      .attach('intentional-service-restart-interruptions', jsonAttachment(restartInterruptions));
    expect(
      errors,
      'endpoint installation/relaunch/removal must not hide API or renderer failures'
    ).toEqual([]);
    stopObserving();
  });
});

async function announceWorkspaceFile(page: Page, root: string, path: string): Promise<void> {
  await page.evaluate(
    ({ workspaceRoot, filePath }) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot, path: filePath, revealPath: filePath },
        })
      );
    },
    { workspaceRoot: root, filePath: path }
  );
}
