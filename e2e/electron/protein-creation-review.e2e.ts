// @electron-lane linux
import { basename, join } from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import { ENTITY_RECORD_ARTIFACT_CURRENT_SCHEMA } from '../../apps/desktop/src/shared/registry-file-types';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const workspaceTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-protein-creation',
      fixture: 'structureMg1655MioC',
    });
    await use(ws);
    ws.cleanup();
  },
});

async function contextMenuLabels(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
      const style = getComputedStyle(element);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((menu) =>
      Array.from(menu.querySelectorAll('button')).map((button) => button.textContent?.trim() ?? '')
    );
  });
}

async function clickMenuItemContaining(
  page: import('@playwright/test').Page,
  pattern: RegExp
): Promise<void> {
  const clicked = await page.evaluate(
    ({ source, flags }) => {
      const re = new RegExp(source, flags);
      const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
        const style = getComputedStyle(element);
        return style.position === 'fixed' && style.zIndex === '10000';
      });
      for (const menu of menus) {
        for (const button of Array.from(menu.querySelectorAll('button'))) {
          if (re.test((button.textContent ?? '').trim())) {
            button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            return true;
          }
        }
      }
      return false;
    },
    { source: pattern.source, flags: pattern.flags }
  );
  if (!clicked) throw new Error(`Menu item matching ${pattern} not found`);
}

async function openFixtureAndRightClickCds(
  page: import('@playwright/test').Page,
  gbFile: string
): Promise<void> {
  await fileTreeItemByName(page, basename(gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing interactive canvas bounding box');

  for (const yOffset of [40, 30, 50, 60, 70, 80, 90, 100, 110, 120]) {
    await page.keyboard.press('Escape').catch(() => undefined);
    await canvas.click({ button: 'right', position: { x: 200, y: yOffset }, force: true });
    const labels = await contextMenuLabels(page);
    if (labels.some((l) => /create amino acid sequence/i.test(l))) return;
  }
  throw new Error('"Create amino acid sequence" menu item never appeared');
}

async function settledHead(
  page: import('@playwright/test').Page,
  workspace: TestWorkspace
): Promise<string> {
  await page.evaluate(async (root) => {
    const bridge = window.__test;
    if (!bridge?.waitForWorkspaceReconcileIdle)
      throw new Error('The workspace reconcile bridge is unavailable.');
    await bridge.waitForWorkspaceReconcileIdle(root);
  }, workspace.dir);
  await expect.poll(() => workspace.git('status --porcelain'), { timeout: 30_000 }).toBe('');
  return workspace.git('rev-parse HEAD');
}

workspaceTest.describe('protein creation review step', () => {
  workspaceTest(
    'confirming the review dialog writes the file, registers the entity, commits, and opens+activates the protein tab',
    async ({ page, workspace }) => {
      test.setTimeout(60_000);
      await openFixtureAndRightClickCds(page, workspace.gbFile);
      const headBefore = await settledHead(page, workspace);
      await clickMenuItemContaining(page, /create amino acid sequence/i);

      const dialog = page.getByTestId('create-amino-acid-sequence-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('create-amino-acid-sequence-preview')).not.toBeEmpty();
      await expect
        .poll(() => page.getByTestId('create-amino-acid-sequence-destination').textContent(), {
          timeout: 5_000,
        })
        .toMatch(/^[^/]+\.entity\.json$/);
      expect(workspace.git('status --porcelain')).toBe('');

      const nameInput = page.getByTestId('create-amino-acid-sequence-name');
      await nameInput.fill('mioC_test_protein');
      await expect
        .poll(() => page.getByTestId('create-amino-acid-sequence-destination').textContent())
        .toMatch(/^mioC_test_protein-[0-9a-f]{8}\.entity\.json$/);

      const destinationRelPath = (await page
        .getByTestId('create-amino-acid-sequence-destination')
        .textContent())!.trim();

      await page.getByTestId('create-amino-acid-sequence-confirm').click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      const artifactPath = join(workspace.dir, destinationRelPath);
      await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);
      const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
        schema?: unknown;
        kind?: unknown;
        name?: unknown;
        fields?: { sequence?: { mode?: unknown; aminoAcids?: unknown } };
      };
      expect(artifact).toMatchObject({
        schema: ENTITY_RECORD_ARTIFACT_CURRENT_SCHEMA,
        kind: 'protein',
        name: 'mioC_test_protein',
        fields: {
          sequence: {
            mode: 'inline',
            aminoAcids: expect.any(String),
          },
        },
      });

      const findRegisteredEntity = async () =>
        page.evaluate(async (path) => {
          const entities = await window.electronAPI.lims.queryEntities({ kind: 'protein' });
          return (
            entities.find(
              (entity) =>
                (entity.fields.artifact as { relativePath?: string } | undefined)?.relativePath ===
                path
            ) ?? null
          );
        }, destinationRelPath);
      await expect.poll(findRegisteredEntity, { timeout: 10_000 }).not.toBeNull();
      const entity = (await findRegisteredEntity())!;
      expect(entity.name).toBe('mioC_test_protein');

      expect(workspace.git('rev-parse HEAD')).not.toBe(headBefore);
      expect(workspace.git(`log -1 --format=%s -- ${destinationRelPath}`)).toBe(
        'Add protein mioC_test_protein'
      );
      expect(workspace.git('status --porcelain')).toBe('');

      await expect
        .poll(() =>
          page.evaluate((entityId) => {
            const store = (window as unknown as DesktopTestWindow).__canvasStore?.getState?.();
            if (!store) return null;
            for (const panel of Object.values(store.panels) as any[]) {
              const tab = panel.tabs.find(
                (t: any) => t.type === 'protein' && t.entityId === entityId
              );
              if (tab) return { found: true, active: panel.activeTabId === tab.id };
            }
            return { found: false, active: false };
          }, entity.id)
        )
        .toEqual({ found: true, active: true });
    }
  );

  workspaceTest(
    'canceling the review dialog leaves the filesystem, registry, and git untouched',
    async ({ page, workspace }) => {
      test.setTimeout(60_000);
      await openFixtureAndRightClickCds(page, workspace.gbFile);
      const headBefore = await settledHead(page, workspace);
      await clickMenuItemContaining(page, /create amino acid sequence/i);

      const dialog = page.getByTestId('create-amino-acid-sequence-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('create-amino-acid-sequence-cancel').click();
      await expect(dialog).toBeHidden();

      expect(workspace.git('rev-parse HEAD')).toBe(headBefore);
      expect(workspace.git('status --porcelain')).toBe('');

      const proteinCount = await page.evaluate(
        async () =>
          (
            await window.electronAPI.lims.queryEntities({
              kind: 'protein',
              includeArchived: true,
              limit: 1,
            })
          ).length
      );
      expect(proteinCount).toBe(0);
    }
  );

  workspaceTest(
    "choosing a folder in the save-location picker writes there instead of the default (source file's own folder)",
    async ({ page, workspace }) => {
      test.setTimeout(60_000);
      mkdirSync(join(workspace.dir, 'proteins'), { recursive: true });

      await openFixtureAndRightClickCds(page, workspace.gbFile);
      await clickMenuItemContaining(page, /create amino acid sequence/i);

      const dialog = page.getByTestId('create-amino-acid-sequence-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });

      await expect(page.getByTestId('protein-save-location-picker')).toBeVisible();
      await expect
        .poll(() => page.getByTestId('create-amino-acid-sequence-destination').textContent())
        .toMatch(/^[^/]+\.entity\.json$/);

      await page
        .getByTestId('protein-save-location-picker')
        .locator('[data-testid="file-tree-item"][data-entry-name="proteins"]')
        .click();
      await expect
        .poll(() => page.getByTestId('create-amino-acid-sequence-destination').textContent())
        .toMatch(/^proteins\//);
      const destinationRelPath = (await page
        .getByTestId('create-amino-acid-sequence-destination')
        .textContent())!.trim();

      await page.getByTestId('create-amino-acid-sequence-confirm').click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      const artifactPath = join(workspace.dir, destinationRelPath);
      await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);
      expect(destinationRelPath.startsWith('proteins/')).toBe(true);
    }
  );
});
