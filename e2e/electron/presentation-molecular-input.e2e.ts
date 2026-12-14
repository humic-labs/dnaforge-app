// @electron-lane linux
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { test, expect } from './electron-fixtures';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';
import { buildDefaultMolecularDocument } from '../../apps/desktop/src/shared/default-molecular-view';
import { getCurrentMolecularSnapshot } from '../../apps/desktop/src/shared/molecular-document';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('a cached chat protein relinquishes global keyboard input during Settings', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    type ObservedPlugin = {
      canvas3d?: {
        input: { keyDown: { subscribe: (listener: (event: { key: string }) => void) => unknown } };
      };
    };
    const observed = window as Window & {
      __e2e4970Keys?: string[];
      __e2e4970Observers?: number;
      __e2e4970KeyTargets?: Array<{ key: string; tag: string | undefined }>;
      __holdMolstarPluginInitializationForTest?: (plugin: ObservedPlugin) => Promise<void>;
    };
    observed.__e2e4970Keys = [];
    observed.__e2e4970Observers = 0;
    observed.__e2e4970KeyTargets = [];
    window.addEventListener('keydown', (event) =>
      observed.__e2e4970KeyTargets!.push({
        key: event.key,
        tag: (event.target as Element | null)?.tagName,
      })
    );
    observed.__holdMolstarPluginInitializationForTest = async (plugin) => {
      observed.__e2e4970Observers!++;
      plugin.canvas3d?.input.keyDown.subscribe((event) => observed.__e2e4970Keys!.push(event.key));
    };
  });
  await page.reload();
  await expect(page.getByTestId('ai-tools-button')).toBeVisible();
  const snapshot = getCurrentMolecularSnapshot(
    await buildDefaultMolecularDocument({
      name: 'Settings protein visibility',
      format: 'cif',
      text: readFileSync(join(__dirname, '../../test-fixtures/molecular-data/1D3Z.cif'), 'utf8'),
      createdAt: 1_000,
      documentId: '1b01a772-2629-4b4d-b8e6-75dc17accf0c',
      referenceId: 'fe019294-f87a-4268-ae20-62404856c6de',
    })
  );
  snapshot.scene = JSON.stringify({
    kind: 'single',
    metadata: { version: '1', timestamp: '2026-11-12T00:00:00Z' },
    root: {
      kind: 'root',
      children: [
        {
          kind: 'download',
          params: { url: 'structure.cif' },
          children: [
            {
              kind: 'parse',
              params: { format: 'mmcif' },
              children: [
                {
                  kind: 'structure',
                  params: { type: 'model' },
                  children: [
                    {
                      kind: 'component',
                      params: { selector: 'all' },
                      children: [
                        {
                          kind: 'representation',
                          params: { type: 'cartoon' },
                          children: [
                            {
                              kind: 'color',
                              params: { color: '#2aa876' },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  });
  const seeded = await page.evaluate(
    async ({ snapshot, root }) => {
      const reference = await window.__test.createEntityReferenceForTest({
        entityType: 'structure',
        displayLabel: snapshot.title,
        locator: 'entity://structure/saved-view:e2e4944-settings-protein',
        data: snapshot,
        source: 'ai',
      });
      const conversationId = crypto.randomUUID();
      const now = Date.now();
      await window.electronAPI.db.execute(
        'INSERT INTO conversations (id,title,workspace_path,created_at,updated_at) VALUES (?,?,?,?,?)',
        [conversationId, 'Settings protein visibility', root, now, now]
      );
      await window.electronAPI.db.execute(
        "INSERT INTO messages (id,conversation_id,turn_id,role,content,tool_name,tool_call_id,created_at) VALUES (?,?,NULL,'tool',?,'mol_save_view','settings-protein',?)",
        [crypto.randomUUID(), conversationId, JSON.stringify({ referenceData: reference }), now]
      );
      await (window as unknown as DesktopTestWindow).__chatStore.getState().loadConversations();
      return { conversationId, referenceId: reference.id, data: reference.data };
    },
    { snapshot, root: workspace.dir }
  );
  await page.getByTestId('ai-tools-button').click();
  await page
    .locator(`[data-testid="ai-conversation-row"][data-conversation-id="${seeded.conversationId}"]`)
    .getByRole('button', {
      name: 'Open recent conversation: Settings protein visibility',
      exact: true,
    })
    .click();
  const preview = page.getByTestId(`molecular-view-preview-${seeded.referenceId}`);
  const inset = page.getByTestId(`molecular-view-inset-${seeded.referenceId}`);
  await preview.scrollIntoViewIfNeeded();
  await expect(inset).toHaveAttribute('data-preview-state', 'loaded', { timeout: 60_000 });
  const key = `molecular-view:${seeded.referenceId}`;
  await expectScientificMolstarDraw(page, key);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { __e2e4970Observers?: number }).__e2e4970Observers ?? 0
      )
    )
    .toBeGreaterThan(0);
  const releaseControlFocus = async () => {
    const focused = page.locator(':focus');
    if (await focused.count()) await focused.blur();
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  };
  const canvas = inset.locator('canvas').first();
  await canvas.click();
  await releaseControlFocus();
  await canvas.hover();
  await page.keyboard.press('F8');
  const keys = () =>
    page.evaluate(() => (window as Window & { __e2e4970Keys?: string[] }).__e2e4970Keys ?? []);
  await info.attach('active-protein-input-observation', {
    body: JSON.stringify(
      await page.evaluate(() => {
        const observed = window as Window & {
          __e2e4970Observers?: number;
          __e2e4970Keys?: string[];
          __e2e4970KeyTargets?: Array<{ key: string; tag: string | undefined }>;
        };
        return {
          observers: observed.__e2e4970Observers,
          keys: observed.__e2e4970Keys,
          targets: observed.__e2e4970KeyTargets,
          active: document.activeElement?.outerHTML.slice(0, 500),
        };
      })
    ),
    contentType: 'application/json',
  });
  expect(await keys()).toContain('F8');
  await info.attach('active-protein-keyboard', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  await expect(page.getByTestId('explorer-workspace-surface')).toHaveAttribute('inert', '');
  await expect(inset).toHaveCount(0);
  await releaseControlFocus();
  await page.evaluate(() => {
    (window as Window & { __e2e4970Keys?: string[] }).__e2e4970Keys = [];
  });
  await page.keyboard.press('F8');
  const hiddenKeys = await keys();
  await info.attach('protein-keyboard-under-settings', {
    body: JSON.stringify({
      hiddenKeys,
      activeElement: await page.evaluate(() => document.activeElement?.tagName),
    }),
    contentType: 'application/json',
  });
  await info.attach('settings-with-cached-protein', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  expect(hiddenKeys).toEqual([]);
  await page.getByTestId('ai-tools-button').click();
  await expect(inset).toHaveAttribute('data-preview-state', 'loaded', { timeout: 60_000 });
  await expectScientificMolstarDraw(page, key);
  await inset.locator('canvas').first().click();
  await releaseControlFocus();
  await inset.locator('canvas').first().hover();
  await page.keyboard.press('F8');
  expect(await keys()).toEqual(['F8']);
});
