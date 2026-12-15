// @electron-lane linux
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';

if (process.env.DNAFORGE_FOREGROUND_WINDOW === '1')
  process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';

interface RerunTestWindow {
  electronAPI: {
    workspace: { createEmptyWorkspace(input: { name: string }): Promise<{ rootPath: string }> };
  };
  __test: {
    mountFolderInPlace(root: string): Promise<void>;
    waitForWorkspaceReconcileIdle(root: string): Promise<void>;
    reconcileWorkspaceRootForTest(root: string): Promise<unknown>;
  };
}

interface PlasmidMarker {
  id: string;
  product: { file: string };
  versionHistory: {
    revisions: Array<{ kind: string; productSnapshot: { path: string } }>;
  };
}

const GENBANK = `LOCUS       final                     60 bp    DNA     circular SYN 03-NOV-2026
DEFINITION  final.
FEATURES             Location/Qualifiers
ORIGIN
        1 atgaccatga ttacggattc actggccgtc gttttacaac gtcgtgactg ggaaaaccct
//
`;
const SECOND_RUN = GENBANK.replace('ORIGIN', 'COMMENT     second run\nORIGIN');

test.describe('rerun adds a version', () => {
  test('a program that saves the same GenBank file again adds a version', async ({ page }) => {
    await page.waitForFunction(() => {
      const w = window as unknown as RerunTestWindow;
      return (
        !!w.electronAPI?.workspace?.createEmptyWorkspace &&
        typeof w.__test?.reconcileWorkspaceRootForTest === 'function'
      );
    });
    const root = await page.evaluate(async () => {
      const w = window as unknown as RerunTestWindow;
      return (await w.electronAPI.workspace.createEmptyWorkspace({ name: 'Rerun' })).rootPath;
    });
    const out = join(root, 'out');
    const source = join(out, 'final.gb');
    const packageRoot = join(out, 'final');
    const marker = () =>
      JSON.parse(
        readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')
      ) as PlasmidMarker;
    const state = () => ({
      out: readdirSync(out).sort(),
      marker: existsSync(join(packageRoot, '.forge', 'plasmid.json')) ? marker() : null,
    });

    mkdirSync(out, { recursive: true });
    writeFileSync(source, GENBANK);
    await page.evaluate(async (workspaceRoot) => {
      const w = window as unknown as RerunTestWindow;
      await w.__test.mountFolderInPlace(workspaceRoot);
      await w.__test.waitForWorkspaceReconcileIdle(workspaceRoot);
    }, root);
    await expect.poll(() => existsSync(source), { timeout: 30_000 }).toBe(false);
    const first = marker();
    await test.info().attach('after-first-run', {
      body: JSON.stringify(state(), null, 2),
      contentType: 'application/json',
    });
    await test.info().attach('after-first-run', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    writeFileSync(source, SECOND_RUN);
    await page.evaluate(async (workspaceRoot) => {
      const w = window as unknown as RerunTestWindow;
      await w.__test.reconcileWorkspaceRootForTest(workspaceRoot);
      await w.__test.waitForWorkspaceReconcileIdle(workspaceRoot);
    }, root);
    await expect.poll(() => existsSync(source), { timeout: 30_000 }).toBe(false);
    await test.info().attach('after-second-run', {
      body: JSON.stringify(state(), null, 2),
      contentType: 'application/json',
    });
    await test.info().attach('after-second-run', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    expect(readdirSync(out).sort()).toEqual(['final']);
    const second = marker();
    expect(second.id).toBe(first.id);
    expect(readFileSync(join(packageRoot, second.product.file), 'utf8')).toBe(SECOND_RUN);
    expect(second.versionHistory.revisions.map((revision) => revision.kind)).toEqual([
      'adopted',
      'sequence-save',
    ]);
    expect(
      readFileSync(
        join(packageRoot, second.versionHistory.revisions[0].productSnapshot.path),
        'utf8'
      )
    ).toBe(GENBANK);
  });
});
