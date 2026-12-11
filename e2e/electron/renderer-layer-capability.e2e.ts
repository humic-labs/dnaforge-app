// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expect, test } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { listAllTools } from './helpers/mcp-tool-list';

test('reports the connected renderer data layer capability through real MCP', async ({
  page,
  workspace,
}) => {
  const native = await page.evaluate(
    () =>
      typeof (window.electronAPI as unknown as { sequenceDataLayers?: { run?: unknown } })
        .sequenceDataLayers?.run === 'function'
  );
  const client = new Client({ name: 'renderer-layer-capability', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  try {
    const tools = await listAllTools(client);
    expect(tools.tools.some((tool) => tool.name === 'sequence_data_layers')).toBe(true);
    const response = await client.callTool({
      name: 'sequence_data_layers',
      arguments: { project: workspace.dir, operation: 'list' },
    });
    if (native) {
      expect(response.isError).not.toBe(true);
      expect(response.structuredContent).toMatchObject({
        ok: true,
        result: { ok: true, status: 'listed', data: { layers: [], errors: [] } },
      });
    } else {
      expect(response.isError).toBe(true);
      expect(response.structuredContent).toMatchObject({
        ok: false,
        error: {
          code: 'CAPABILITY_UNAVAILABLE',
          details: { stateChanged: false, partialEffects: [] },
        },
      });
    }
  } finally {
    await client.close();
  }
});
