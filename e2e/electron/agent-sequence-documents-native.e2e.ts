// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

test.use({ sidecarOwnership: 'electron' });

type Sequence = {
  documentId: string;
  version: number;
  revision: string;
  dirty: boolean;
  canUndo: boolean;
  bases: { text: string };
  annotationCount: number;
  annotations: Array<{ name: string; start: number; end: number; index: number }>;
};

test('a closed sequence uses the native owner before sharing later human input, stale refusal and Save/Close', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const original = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
  await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  const client = new Client({ name: 'e2e3215-native-sequence-owner-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: T }).result;
  }
  const inspect = () =>
    call<Sequence>('sequence_document', {
      documentId,
      operation: { kind: 'inspect', limit: 10000, annotationLimit: 200 },
    });
  const change = (state: Sequence, operation: Record<string, unknown>) =>
    call<Sequence>('sequence_document', { documentId, expectedVersion: state.version, operation });
  try {
    let state = await inspect();
    expect(state.bases.text).toBe(original.sequence);
    const prefix = original.sequence.slice(0, 4) === 'TTTT' ? 'AAAA' : 'TTTT';
    state = await change(state, {
      kind: 'replace-bases',
      start: 0,
      end: 4,
      bases: prefix,
      expectedBases: original.sequence.slice(0, 4),
    });
    state = await change(state, {
      kind: 'add-annotation',
      annotation: {
        name: 'Native owner proof',
        type: 'misc_feature',
        start: 5,
        end: 8,
        direction: 1,
        color: '#888888',
      },
    });
    state = await change(state, { kind: 'undo' });
    expect(state.annotationCount).toBe(original.annotations.length);
    state = await change(state, { kind: 'redo' });
    state = await change(state, { kind: 'save', message: 'Save closed native sequence' });
    expect(state.dirty).toBe(false);
    let disk = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
    expect(disk.sequence).toBe(prefix + original.sequence.slice(4));
    expect(
      disk.annotations.find((annotation) => annotation.name === 'Native owner proof')
    ).toMatchObject({ start: 5, end: 8 });
    await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
    const generic = await call<{
      kind: string;
      revision: string;
      sequence: { documentId: string };
    }>('file_document', { target: { path: workspace.gbFile }, operation: { kind: 'inspect' } });
    expect(generic.kind).toBe('sequence');
    expect(generic.sequence.documentId).toBe(documentId);
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await page.getByTestId('sequence-edit-button').click();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });
    await page.evaluate((id) => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      const bridge = window.__test as unknown as {
        getSequenceStore(): {
          dispatchEdit(documentId: string, action: { type: 'SET_CURSOR'; position: number }): void;
        };
      };
      bridge.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
    }, documentId);
    await page.keyboard.type('AA');
    state = await inspect();
    expect(state.bases.text).toBe('AA' + prefix + original.sequence.slice(4));
    const stale = await client.callTool({
      name: 'file_document',
      arguments: {
        target: { documentId },
        expectedRevision: generic.revision,
        operation: { kind: 'undo' },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_FILE_DRAFT');
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
    disk = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
    expect(disk.sequence).toBe('AA' + prefix + original.sequence.slice(4));
    expect(
      disk.annotations.find((annotation) => annotation.name === 'Native owner proof')
    ).toMatchObject({ start: 7, end: 10 });
    const views = await call<{
      focusedPanelId: string;
      panels: Array<{ id: string; activeTabId: string }>;
    }>('app_views', { operation: { kind: 'inspect' } });
    const tabId = views.panels.find((panel) => panel.id === views.focusedPanelId)!.activeTabId;
    await page.getByTestId(`tab-close-${tabId}`).click();
    await expect(page.getByTestId(`tab-close-${tabId}`)).toHaveCount(0);
    state = await inspect();
    expect(state.dirty).toBe(false);
    expect(state.bases.text).toBe(disk.sequence);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
