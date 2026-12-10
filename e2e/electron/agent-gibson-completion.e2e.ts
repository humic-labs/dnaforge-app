// @electron-lane linux
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { callStdioTool } from './helpers/accepted-assembly-mcp';
import { runGibsonAgentWorkflow } from '../helpers/gibson-agent-workflow.mjs';

test('default local agent drafts, refines and finalizes the exact RAD51 construct in its saved project', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e4083-gibson-author', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      const evidence = await runGibsonAgentWorkflow({
        page,
        repo: resolve(__dirname, '../..'),
        call: (name: string, args: Record<string, unknown>) => callStdioTool(client, name, args),
        step: async (name: string, assertion: () => Promise<void>) => {
          await assertion();
          await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
        },
      });
      expect(errors).toEqual([]);
      await testInfo.attach('gibson-completion', {
        body: JSON.stringify(evidence),
        contentType: 'application/json',
      });
    },
    { label: 'E2E-4083 default authoring grant' }
  );
});
