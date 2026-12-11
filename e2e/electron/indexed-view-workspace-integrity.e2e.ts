// @electron-lane linux
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createTestWorkspace, fixturePath } from './fixtures/git-workspace';
import { closeIndexedApp, launchIndexedApp, REPO_ROOT } from './indexed-view/harness';
import { pngAttachment } from '../helpers/test-attachments';
import { readWorkspaceRoots } from './helpers/renderer-workspace-mount';

// eslint-disable-next-line no-empty-pattern -- This spec owns its Electron process and uses no browser fixtures.
test('the viewer writes in its disposable project and preserves tracked starter files', async ({}, testInfo) => {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8' }).trim();
  const starter = fixturePath('smallCircular');
  const trackedBlob = git('rev-parse', 'HEAD:' + relative(REPO_ROOT, starter));
  expect(git('hash-object', starter)).toBe(trackedBlob);
  const missingFiles = () => git('ls-files', '--deleted', '--', 'test-fixtures');
  expect(missingFiles()).toBe('');

  const viewer = await launchIndexedApp('viewer-file-integrity', {
    recordVideoDir: process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR,
  });
  const video = viewer.page.video();
  let workspace: string;
  try {
    const root = await viewer.app.evaluate(() =>
      process.argv.find((arg) => arg.startsWith('--workspace='))?.slice('--workspace='.length)
    );
    expect(root).toBeTruthy();
    workspace = realpathSync(root!);
    expect(dirname(workspace)).toBe(realpathSync(join(homedir(), '.waypoint-test')));
    const rendererRoots = await viewer.page.evaluate(readWorkspaceRoots);
    expect(rendererRoots).toContain(workspace);
    expect(rendererRoots).not.toContain(realpathSync(join(REPO_ROOT, 'test-fixtures')));

    const note = join(workspace, 'viewer-note.txt');
    await viewer.page.evaluate(
      (path) => window.electronAPI.fs.writeTextFile(path, 'viewer note'),
      note
    );
    expect(readFileSync(note, 'utf8')).toBe('viewer note');
    await testInfo.attach(
      'recorded-feature-final-state',
      pngAttachment(await viewer.page.screenshot())
    );
  } finally {
    await closeIndexedApp(viewer);
    if (video)
      await testInfo.attach('recorded-feature-window', {
        path: await video.path(),
        contentType: 'video/webm',
      });
  }

  expect(existsSync(workspace)).toBe(false);
  expect(git('hash-object', starter)).toBe(trackedBlob);
  expect(missingFiles()).toBe('');
  const following = createTestWorkspace({ name: 'viewer-following-reader' });
  try {
    expect(git('hash-object', following.gbFile)).toBe(trackedBlob);
  } finally {
    following.cleanup();
  }
});
