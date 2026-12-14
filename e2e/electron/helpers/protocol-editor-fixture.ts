import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { expect, type Page } from '@playwright/test';

export const protocolPath = (name: string) => `Protocols/${name}/.forge/protocol.json`;
const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export function seedProtocolEditor(root: string, name: string) {
  const path = join(root, protocolPath(name));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      schema: 'dnaforge.protocol.v1',
      kind: 'protocol',
      id: name,
      title: name,
      editable: true,
      overview: rich('Original overview'),
      steps: [{ id: 'step-a', ordinal: 1, title: 'Prepare', content: rich('Original step') }],
      inputs: [],
      outputs: [],
      links: [],
      version: {
        sourceVersionId: 'local-v1',
        pinnedVersionHash: `sha256:${'a'.repeat(64)}`,
        immutable: false,
        importedAt: '2026-11-02T00:00:00.000Z',
      },
      provenance: {
        immutableSource: false,
        provider: 'dnaforge',
        capturedAt: '2026-11-02T00:00:00.000Z',
      },
    })
  );
}

export async function openProtocol(page: Page, name: string) {
  const parent = page
    .locator('[data-testid="file-tree-item"][data-entry-name="Protocols"]')
    .first();
  await expect(parent).toBeVisible();
  if ((await parent.getAttribute('aria-expanded')) !== 'true') await parent.click();
  await page.locator('[data-testid="file-tree-item"]', { hasText: name }).first().dblclick();
  await expect(page.locator('[data-testid="scientific-document-tab"]:visible')).toBeVisible();
  return page.locator('[data-testid="scientific-document-tab"]:visible');
}
