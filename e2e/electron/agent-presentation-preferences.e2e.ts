// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect, selectSettingsSection } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import type {
  AdministrationRequest,
  AdministrationResult,
} from '../../apps/desktop/src/shared/administration';

test.use({ sidecarOwnership: 'electron' });

test('agent preferences share native persistence with editable guidance and survive reload', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'agent-presentation-preferences', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async (operation: AdministrationRequest['operation']) => {
    const response = await client.callTool({ name: 'administration', arguments: { operation } });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: AdministrationResult }).result;
  };
  try {
    const before = await call({ kind: 'inspect-settings' });
    if (before.kind !== 'settings') throw Error('Native settings unavailable');
    expect(before.snapshot.values.molecularAgentInstructions).toContain('named overview');
    await selectSettingsSection(page, 'ai');
    await page
      .getByTestId('molecular-agent-instructions')
      .fill('Prefer a single overview unless detail is useful.');
    await page.getByTestId('save-agent-presentation-preferences').click();
    await expect(page.getByTestId('save-agent-presentation-preferences')).toHaveCount(0);
    const configured = await call({ kind: 'inspect-settings' });
    if (configured.kind !== 'settings') throw Error('Native settings unavailable');
    const remembered = await call({
      kind: 'update-settings',
      expectedRevision: configured.snapshot.revision,
      patch: { rememberedAgentPreferences: 'Keep RNA purple in future presentations.' },
    });
    expect(remembered).toMatchObject({ kind: 'settings', snapshot: { persistence: 'saved' } });
    await expect(page.getByTestId('remembered-agent-preferences')).toHaveValue(
      'Keep RNA purple in future presentations.'
    );
    await page.reload();
    await selectSettingsSection(page, 'ai');
    await expect(page.getByTestId('molecular-agent-instructions')).toHaveValue(
      'Prefer a single overview unless detail is useful.'
    );
    await expect(page.getByTestId('remembered-agent-preferences')).toHaveValue(
      'Keep RNA purple in future presentations.'
    );
    await info.attach('retained-agent-preferences', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.getByRole('button', { name: 'Restore default guidance', exact: true }).click();
    await page.getByRole('button', { name: 'Clear remembered preferences', exact: true }).click();
    await page.getByTestId('save-agent-presentation-preferences').click();
    await expect(page.getByTestId('save-agent-presentation-preferences')).toHaveCount(0);
    const restored = await call({ kind: 'inspect-settings' });
    expect(restored).toMatchObject({
      kind: 'settings',
      snapshot: { values: { rememberedAgentPreferences: '' }, persistence: 'saved' },
    });
    if (restored.kind !== 'settings') throw Error('Native settings unavailable');
    expect(restored.snapshot.values.molecularAgentInstructions).toBe(
      before.snapshot.values.molecularAgentInstructions
    );
    expect(errors).toEqual([]);
    await info.attach('native-agent-preferences', {
      body: JSON.stringify({ configured, remembered, restored }),
      contentType: 'application/json',
    });
  } finally {
    await client.close();
  }
});
