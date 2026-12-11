import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { buildDefaultMolecularDocument } from '../../../apps/desktop/src/shared/default-molecular-view';
import { getCurrentMolecularSnapshot } from '../../../apps/desktop/src/shared/molecular-document';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { expectScientificMolstarDraw } from './expect-scientific-molstar-draw';

export async function openSavedChatStructure(page: Page, workspaceRoot: string) {
  const snapshot = getCurrentMolecularSnapshot(
    await buildDefaultMolecularDocument({
      name: 'Settings protein visibility',
      format: 'cif',
      text: readFileSync(join(__dirname, '../../../test-fixtures/molecular-data/1D3Z.cif'), 'utf8'),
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
    { snapshot, root: workspaceRoot }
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
  return { snapshot, seeded, preview, inset, key };
}
