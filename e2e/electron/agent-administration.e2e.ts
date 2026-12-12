// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect, selectSettingsSection } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import type {
  AdministrationRequest,
  AdministrationResult,
} from '../../apps/desktop/src/shared/administration';

test('agent and human appearance commands share native settings, stale refusal and reload persistence', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e3215-administration-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(operation: AdministrationRequest['operation']) {
    const response = await client.callTool({ name: 'administration', arguments: { operation } });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: AdministrationResult }).result;
  }
  try {
    await expect(page.getByTestId('settings-panel')).not.toBeVisible();
    const before = await call({ kind: 'inspect-settings' });
    if (before.kind !== 'settings') throw new Error('Native settings inspection is missing.');
    const updated = await call({
      kind: 'update-settings',
      expectedRevision: before.snapshot.revision,
      patch: { theme: 'dark', assemblyColorScheme: 'carbon', webglPerformance: 'stability' },
    });
    if (updated.kind !== 'settings') throw new Error('Native settings update is missing.');
    await expect(page.locator('html')).toHaveClass(/dark/u);
    await expect(page.getByTestId('administration-approval')).toHaveCount(0);
    await selectSettingsSection(page, 'appearance');
    await expect(page.getByTestId('assembly-color-scheme-carbon')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
      'data-value',
      'stability'
    );
    await page.getByTestId('theme-toggle-light').click();
    await expect(page.locator('html')).not.toHaveClass(/dark/u);
    const stale = await client.callTool({
      name: 'administration',
      arguments: {
        operation: {
          kind: 'update-settings',
          expectedRevision: updated.snapshot.revision,
          patch: { theme: 'dark' },
        },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_ADMINISTRATION_SETTINGS');
    await page.getByTestId('assembly-color-scheme-material').click();
    await expect(page.getByTestId('assembly-color-scheme-material')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    const shared = await call({ kind: 'inspect-settings' });
    expect(shared).toMatchObject({
      kind: 'settings',
      snapshot: {
        values: { theme: 'light', assemblyColorScheme: 'material', webglPerformance: 'stability' },
        persistence: 'saved',
      },
    });
    await page.reload();
    await selectSettingsSection(page, 'appearance');
    await expect(page.locator('html')).not.toHaveClass(/dark/u);
    await expect(page.getByTestId('assembly-color-scheme-material')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
      'data-value',
      'stability'
    );
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
