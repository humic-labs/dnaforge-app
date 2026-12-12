// @electron-lane linux
import { waitForFilesWindow } from './helpers/standalone-electron';
import { test, expect } from './electron-fixtures';
import { join } from 'path';
import { mkdtempSync, writeFileSync, readdirSync, existsSync } from 'fs';

test.use({ startupMode: 'empty-e2e' });

type Bridge = {
  __test?: { importFolderWithProgress?: (path: string) => Promise<unknown> };
  __loadCount?: number;
  __obs?: MutationObserver;
};

function makeSourceFolder(parent: string, prefix: string): string {
  const dir = mkdtempSync(join(parent, prefix));
  for (let i = 0; i < 3; i += 1) {
    writeFileSync(join(dir, `f${i}.gb`), `LOCUS f${i} ${10 + i} bp\nORIGIN\n//\n`);
  }
  return dir;
}

test('importing a folder does not re-read the already-mounted folders (no flash)', async ({
  electronApp,
  workspace,
}) => {
  const srcA = makeSourceFolder(workspace.dir, 'reflash-a-');
  const srcB = makeSourceFolder(workspace.dir, 'reflash-b-');
  const srcC = makeSourceFolder(workspace.dir, 'reflash-c-');

  const app = electronApp;
  let realUserData = '';
  const page = await waitForFilesWindow(app);
  await page.waitForFunction(
    () => Boolean((window as unknown as Bridge).__test?.importFolderWithProgress),
    null,
    { timeout: 20_000 }
  );

  realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
  const managedRoot = join(realUserData, 'managed-workspaces');

  for (const [index, src] of [srcA, srcB].entries()) {
    await page.evaluate(
      (s) => (window as unknown as Bridge).__test!.importFolderWithProgress!(s),
      src
    );
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThanOrEqual(index + 1);
  }

  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const container =
            document.querySelector('[data-testid="file-browser-scroll-container"]') ??
            document.body;
          return (container.textContent ?? '').includes('Loading...');
        }),
      { timeout: 20_000 }
    )
    .toBe(false);

  await page.evaluate(() => {
    const w = window as unknown as Bridge;
    w.__loadCount = 0;
    const container =
      document.querySelector('[data-testid="file-browser-scroll-container"]') ?? document.body;
    // Counts each "Loading..." indicator once, including one that is already inside a newly added
    // folder by the time the observer runs.
    const seen = new WeakSet<Element>();
    const indicators = (node: Node): Element[] => {
      if (node instanceof Text)
        return node.data.includes('Loading...') && node.parentElement ? [node.parentElement] : [];
      if (!(node instanceof Element)) return [];
      return [node, ...node.querySelectorAll('*')].filter(
        (element) =>
          element.childElementCount === 0 && (element.textContent ?? '').includes('Loading...')
      );
    };
    w.__obs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((node) => {
          for (const indicator of indicators(node)) {
            if (seen.has(indicator)) continue;
            seen.add(indicator);
            w.__loadCount = (w.__loadCount ?? 0) + 1;
          }
        });
      }
    });
    w.__obs.observe(container, { childList: true, subtree: true });
  });
  await page.evaluate(
    (s) => (window as unknown as Bridge).__test!.importFolderWithProgress!(s),
    srcC
  );
  // window: absence of extra Loading flashes. Polling loadCount<=1
  await page.waitForTimeout(4000);

  const loadCount = (await page.evaluate(() => {
    const w = window as unknown as Bridge;
    w.__obs?.disconnect();
    return w.__loadCount ?? 0;
  })) as number;

  console.log(`[no-reflash] "Loading…" insertions during import: ${loadCount}`);
  expect(loadCount).toBeLessThanOrEqual(1);
});
