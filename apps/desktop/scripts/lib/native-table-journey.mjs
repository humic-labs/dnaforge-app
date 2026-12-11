import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';

const appDir = fileURLToPath(new URL('../../', import.meta.url));
const root = resolve(appDir, '../..');

export const tableExpect = baseExpect.configure({ timeout: 60_000 });

export function tableBlocks(node) {
  return [
    ...(node.type === 'embed' && node.attrs?.type === 'table' ? [node.attrs] : []),
    ...(node.content ?? []).flatMap(tableBlocks),
  ];
}

export async function createSavedInlineTable(
  { page, capture, receipt, modifier },
  workspaceRoot,
  { recordSaveTiming = false } = {}
) {
  await page.evaluate((path) => window.__test.mountFolderInPlace(path), workspaceRoot);
  const pageId = await page.evaluate(async (workspaceRoot) => {
    const before = new Set(Object.keys(window.__test.getPageStore().pages));
    await window.__test.createNotebookArtifact({
      workspaceRoot,
      parentPath: workspaceRoot,
      artifactTitle: 'Independent table acceptance',
      artifactFileName: 'Independent table acceptance',
    });
    const created = Object.keys(window.__test.getPageStore().pages).filter((id) => !before.has(id));
    if (created.length !== 1) throw new Error('Expected exactly one new notebook');
    return created[0];
  }, workspaceRoot);
  receipt.pageId = pageId;
  const inspect = () =>
    page.evaluate(
      (documentId) =>
        window.electronAPI.notebook.execute({
          documentId,
          operation: { kind: 'inspect-copy' },
        }),
      pageId
    );
  const notebook = page.locator(`[data-page-id=${JSON.stringify(pageId)}]`);
  const editor = notebook.locator('.tiptap[contenteditable="true"]');
  await tableExpect(editor).toBeVisible();
  await editor.focus();
  await page.keyboard.type('/table');
  await tableExpect(
    page.locator('[data-tippy-root]').getByRole('option', { name: 'Table', exact: true })
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await tableExpect(notebook.getByLabel('rows', { exact: true })).toBeFocused();
  await page.keyboard.type('3');
  await page.keyboard.press('Tab');
  await tableExpect(notebook.getByLabel('cols', { exact: true })).toBeFocused();
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  const sourceGrid = notebook.getByTestId('table-grid');
  await tableExpect(
    sourceGrid.getByLabel('Table keyboard navigation', { exact: true })
  ).toBeFocused();
  await page.keyboard.type('baseline-retained');
  await page.keyboard.press('Enter');
  const initialSaveStartedAt = recordSaveTiming ? Date.now() : undefined;
  await page.keyboard.press(`${modifier}+S`);
  await tableExpect
    .poll(async () => {
      const snapshot = await inspect();
      return (
        !snapshot.dirty &&
        !snapshot.saving &&
        tableBlocks(snapshot.copy.content)[0]?.data.cells?.[0]?.[0]?.value
      );
    })
    .toBe('baseline-retained');
  if (recordSaveTiming) receipt.initialSaveElapsedMs = Date.now() - initialSaveStartedAt;
  const baseline = await inspect();
  receipt.before = baseline;
  await capture('saved-inline-table', { table: tableBlocks(baseline.copy.content)[0] });
  return { pageId, notebook, inspect, baseline };
}

export async function runTableJourney({ out, workspaceRoot, pageTimeout }, run) {
  const receipt = {
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    startedAt: new Date().toISOString(),
    workspaceRoot,
    steps: [],
    pageErrors: [],
    consoleErrors: [],
  };
  let browser;
  let page;
  let recording;
  const frames = [];

  async function capture(name, details = {}) {
    const file = `${String(receipt.steps.length + 1).padStart(2, '0')}-${name}.png`;
    await page.screenshot({ path: join(out, file) });
    receipt.steps.push({ name, details, file, at: new Date().toISOString() });
  }

  try {
    const status = execFileSync(
      process.execPath,
      ['scripts/dev-single-instance-guard.cjs', '--status'],
      {
        cwd: appDir,
        encoding: 'utf8',
        timeout: 15_000,
      }
    );
    assert.match(status, /^ELECTRON_DEV_(?:HEALTHY|ATTACHED|STARTING)$/mu);
    const renderer = status.match(/Desktop renderer:\s*(http:\/\/[^\s]+)/u)?.[1];
    const cdp = status.match(/DevTools\/CDP:\s*(http:\/\/127\.0\.0\.1:\d+)/u)?.[1];
    assert.ok(renderer && cdp, 'The guard must identify this checkout renderer');
    browser = await chromium.connectOverCDP(cdp);
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => new URL(candidate.url()).origin === new URL(renderer).origin);
    assert.ok(page, 'No page belongs to this checkout');
    if (pageTimeout !== undefined) page.setDefaultTimeout(pageTimeout);
    receipt.runtime = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
    assert.equal(receipt.runtime.projectRoot, root);
    receipt.startup = await page.evaluate(() => window.electronAPI.startup.getState());
    assert.equal(receipt.startup.pageLoaded, true);
    assert.equal(receipt.startup.shellReady, true);
    assert.ok(typeof receipt.startup.loadId === 'string' && receipt.startup.loadId.length);
    receipt.launcherStatus = status.split('\n')[0];
    mkdirSync(join(out, 'frames'), { recursive: true });
    recording = await page.context().newCDPSession(page);
    recording.on('Page.screencastFrame', (event) => {
      const file = `frame-${String(frames.length).padStart(6, '0')}.jpg`;
      writeFileSync(join(out, 'frames', file), Buffer.from(event.data, 'base64'));
      frames.push({
        file,
        timestamp: event.metadata.timestamp,
        receivedAt: new Date().toISOString(),
      });
      void recording
        .send('Page.screencastFrameAck', { sessionId: event.sessionId })
        .catch(() => {});
    });
    await recording.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 80,
      maxWidth: 1280,
      maxHeight: 800,
    });
    await page.waitForFunction(() => window.__test?.mountFolderInPlace);
    page.on('pageerror', (error) => receipt.pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') receipt.consoleErrors.push(message.text());
    });
    const modifier = await page.evaluate(() =>
      /mac/i.test(navigator.platform) ? 'Meta' : 'Control'
    );
    await run({ page, capture, receipt, modifier });
    receipt.status = 'passed';
  } catch (error) {
    receipt.status = 'failed';
    receipt.error = error.stack ?? String(error);
    if (page) await capture('failed').catch(() => {});
    process.exitCode = 1;
  } finally {
    if (recording) {
      await recording.send('Page.stopScreencast').catch(() => {});
      writeFileSync(join(out, 'frames', 'manifest.json'), JSON.stringify(frames, null, 2));
      const timeline = frames
        .flatMap((frame, index) => [
          `file '${frame.file}'`,
          `duration ${index + 1 < frames.length ? Math.max(0.025, frames[index + 1].timestamp - frame.timestamp) : 1}`,
        ])
        .join('\n');
      if (frames.length) {
        writeFileSync(
          join(out, 'frames', 'timeline.txt'),
          `${timeline}\nfile '${frames.at(-1).file}'\n`
        );
        try {
          execFileSync(
            'ffmpeg',
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-f',
              'concat',
              '-safe',
              '0',
              '-i',
              join(out, 'frames', 'timeline.txt'),
              '-vf',
              'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=10,format=yuv420p',
              '-movflags',
              '+faststart',
              join(out, 'native-table-journey.mp4'),
            ],
            { timeout: 30_000 }
          );
          receipt.recording = {
            file: 'native-table-journey.mp4',
            originalFrames: frames.length,
            manifest: 'frames/manifest.json',
          };
        } catch (error) {
          receipt.recording = { originalFrames: frames.length, encodingError: String(error) };
        }
      }
      await recording.detach().catch(() => {});
    }
    receipt.finishedAt = new Date().toISOString();
    writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
    await browser?.close();
  }
  return receipt;
}
