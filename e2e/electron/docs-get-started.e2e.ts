// @electron-lane linux
import { createServer, type Server } from 'node:http';
import { getReleaseNote, VERSION_HISTORY } from '../../apps/desktop/src/lib/release-notes';
import { test, expect } from './electron-fixtures';

let feedbackServer: Server;
let feedbackUrl: string;
let previousFeedbackUrl: string | undefined;
const feedbackBodies: unknown[] = [];

test.beforeAll(async () => {
  previousFeedbackUrl = process.env.FEEDBACK_URL;
  feedbackServer = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET') {
      response.writeHead(200);
      response.end(JSON.stringify({ protocol: 'dnaforge.feedback.v1' }));
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405);
      response.end(JSON.stringify({ ok: false }));
      return;
    }
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      let payload: unknown;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        response.writeHead(400);
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      if (
        !payload ||
        typeof payload !== 'object' ||
        !('submission_id' in payload) ||
        typeof payload.submission_id !== 'string' ||
        !payload.submission_id
      ) {
        response.writeHead(400);
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      feedbackBodies.push(payload);
      response.writeHead(201);
      response.end(JSON.stringify({ ok: true, submission_id: payload.submission_id }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    feedbackServer.once('error', reject);
    feedbackServer.listen(0, '127.0.0.1', resolve);
  });
  const address = feedbackServer.address();
  if (!address || typeof address === 'string') throw new Error('feedback server has no TCP port');
  feedbackUrl = `http://127.0.0.1:${address.port}/api/feedback`;
  process.env.FEEDBACK_URL = feedbackUrl;
});

test.afterAll(async () => {
  if (previousFeedbackUrl === undefined) delete process.env.FEEDBACK_URL;
  else process.env.FEEDBACK_URL = previousFeedbackUrl;
  await new Promise<void>((resolve, reject) => {
    feedbackServer.close((error) => (error ? reject(error) : resolve()));
  });
});

test('Home preserves the artifact identity, opens available release notes, and returns', async ({
  page,
}) => {
  const provenance = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
  await page.getByTestId('home-button').click();
  const home = page.getByTestId('home-panel');
  await expect(home).toBeVisible();
  await expect(home.getByRole('heading', { name: 'Open tabs' })).toHaveCount(0);
  await expect(home.getByRole('heading', { name: 'Recently edited' })).toBeVisible();
  await expect(home.getByTestId('home-ask-ai-footer')).toBeVisible();

  let notesVersion = provenance.appVersion;
  if (provenance.isReleaseBuild) {
    await home.getByRole('button', { name: `New in v${notesVersion} →` }).click();
  } else {
    await expect(home.getByRole('button', { name: /^New in v/ })).toHaveCount(0);
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
    const about = page.getByTestId('settings-section-about');
    await expect(about).not.toContainText(/Currently running v|released \d/);
    const sourceVersion = provenance.appVersion.split('+')[0];
    notesVersion = getReleaseNote(sourceVersion) ? sourceVersion : VERSION_HISTORY[0];
    await about.getByTestId('settings-open-release-notes').click();
  }
  const dialog = page.getByRole('dialog', { name: 'Release notes' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('release-notes-modal-version-picker')).toHaveValue(notesVersion);

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  if (!provenance.isReleaseBuild) await page.keyboard.press('Escape');
  await page.getByTestId('home-button').click();
  await expect(home).toBeVisible();
});

test('Feedback submits through the desktop IPC route and shows the accepted state', async ({
  page,
}) => {
  const desktopVersion = await page.evaluate(
    async () => (await window.electronAPI.runtime.getProvenance()).appVersion
  );
  feedbackBodies.length = 0;
  const message = 'E2E-2521 guide journey feedback check';

  await page.getByRole('button', { name: 'Send feedback' }).click();
  await expect(page.getByRole('heading', { name: 'Send Feedback' })).toBeVisible();
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  await page.getByPlaceholder('Tell us what you think, or report a bug...').fill(message);
  await send.click();

  await expect(page.getByText('Feedback received — thank you!')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Send Feedback' })).toHaveCount(0);
  await expect
    .poll(() => feedbackBodies)
    .toEqual([expect.objectContaining({ message, app_version: desktopVersion })]);
});
