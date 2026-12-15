// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as nativeTest, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';

const test = nativeTest.extend({
  workspace: async ({ sidecarRuntime }, use) => {
    const workspace = createTestWorkspace({
      name: 'untrusted-desktop',
      additionalFiles: ['codeHtml'],
    });
    const marker = join(workspace.dir, 'untrusted-helper-ran');
    const helper = join(workspace.dir, '.git', 'untrusted-monitor.sh');
    writeFileSync(helper, `#!/bin/sh\nprintf ran > '${marker}'\nprintf 'token\\000'\n`, {
      mode: 0o700,
    });
    execFileSync('git', ['config', 'core.fsmonitor', helper], { cwd: workspace.dir });
    writeFileSync(join(workspace.dir, 'notes.txt'), 'safe project bytes\n');
    writeFileSync(join(workspace.dir, '.gitattributes'), 'notes.txt filter=untrusted\n');
    execFileSync('git', ['config', 'filter.untrusted.clean', `${helper}; cat`], {
      cwd: workspace.dir,
    });
    execFileSync('git', ['config', 'filter.untrusted.smudge', `${helper}; cat`], {
      cwd: workspace.dir,
    });
    writeFileSync(
      join(workspace.dir, 'report.html'),
      `<!doctype html><h1>Untrusted report</h1>
      <p id="result">scripts disabled</p><script>
      (async () => {
        try {
          const response = await fetch('http://127.0.0.1:${sidecarRuntime.apiPort}/agent-grants/api-keys', {
            method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({label:'Untrusted HTML fixture'})
          });
          document.querySelector('#result').textContent = String(response.status);
        } catch { document.querySelector('#result').textContent = 'network denied'; }
      })();
      </script>`
    );
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.use({ sidecarOwnership: 'electron' });

test('opening project files never executes repository helpers', async ({
  page,
  workspace,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const notes = fileTreeItemByName(page, 'notes.txt');
  await expect(notes).toBeVisible();
  await notes.dblclick();
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveAttribute(
    'data-tab-label',
    'notes.txt'
  );
  const result = await page.evaluate(
    (root) => window.electronAPI.shell.execute('git', ['status', '--porcelain'], root),
    workspace.dir
  );
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('notes.txt');
  const saved = await page.evaluate(async (root) => {
    const added = await window.electronAPI.shell.execute('git', ['add', '--', 'notes.txt'], root);
    const committed = await window.electronAPI.shell.execute(
      'git',
      ['commit', '-m', 'Save ordinary project notes'],
      root
    );
    const restored = await window.electronAPI.shell.execute(
      'git',
      ['checkout', '--', 'notes.txt'],
      root
    );
    return { added: added.code, committed: committed.code, restored: restored.code };
  }, workspace.dir);
  expect(saved).toEqual({ added: 0, committed: 0, restored: 0 });
  await info.attach('project-after-status', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  expect(existsSync(join(workspace.dir, 'untrusted-helper-ran'))).toBe(false);
  expect(errors).toEqual([]);
});

test('scripted HTML cannot obtain sidecar authority while the app can', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const report = fileTreeItemByName(page, 'report.html');
  await expect(report).toBeVisible();
  await report.dblclick();
  const frame = page.frameLocator('[data-testid="html-viewer-iframe"]');
  await expect(frame.locator('#result')).toHaveText('scripts disabled');
  const trusted = await page.evaluate(async () => {
    const url = `${await window.electronAPI.config.getApiUrl()}/services/`;
    const direct = await fetch(url);
    const workerUrl = URL.createObjectURL(
      new Blob(
        [
          'onmessage = async ({ data }) => { try { postMessage((await fetch(data)).status); } catch { postMessage(-1); } };',
        ],
        { type: 'text/javascript' }
      )
    );
    const worker = new Worker(workerUrl);
    try {
      const workerStatus = await new Promise<number>((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = reject;
        worker.postMessage(url);
      });
      return { main: direct.status, worker: workerStatus };
    } finally {
      worker.terminate();
      URL.revokeObjectURL(workerUrl);
    }
  });
  expect(trusted).toEqual({ main: 200, worker: 200 });
  await info.attach('html-before-script-opt-in', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByTestId('html-viewer-enable-scripts').check();
  await expect(frame.locator('#result')).toHaveText('network denied');
  const grants = await page.evaluate(async () => {
    const response = await fetch(`${await window.electronAPI.config.getApiUrl()}/agent-grants`);
    const body = await response.json();
    return body.grants.map((grant: { label: string }) => grant.label);
  });
  expect(grants).not.toContain('Untrusted HTML fixture');
  await info.attach('html-denied-sidecar-authority', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(page.getByTestId('html-viewer-iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  expect(errors).toEqual([]);
});
