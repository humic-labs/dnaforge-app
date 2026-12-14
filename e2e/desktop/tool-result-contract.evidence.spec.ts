import { join } from 'node:path';
import { expect, test } from './evidence-fixtures';

test('@evidence import source refusal agrees with its renderer action', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  const result = await desktopPage.evaluate(async () => {
    const modulePath = '/src/features/agent-bridge/renderer-bridge.ts';
    const { callRendererTool } = await import(/* @vite-ignore */ modulePath);
    const records: Array<{ status: string; error?: { code: string } }> = [];
    const response = await callRendererTool(
      {
        tool_name: 'import_sequence',
        args: { source: { kind: 'url', url: 'https://example.org/sequence.gb' } },
        agent_identity: 'e2e2701-browser',
        action_id: 'e2e2701-browser-source-refusal',
      },
      {
        folders: [{ path: '/mock/lab', name: 'lab', addedAt: 1 }],
        agentCapabilities: [
          'create-entity',
          'read-sequences',
          'modify-tabs',
          'external-fetch:annotation',
        ],
        auditSink: {
          write: async (record: { status: string }) => {
            records.push(record);
            return `browser-audit-${records.length}`;
          },
        },
      }
    );
    return { response, records };
  });
  expect(result.response).toMatchObject({
    ok: false,
    error: {
      code: 'IMPORT_FAILED',
      retriable: false,
      details: { stateChanged: false, partialEffects: [] },
    },
  });
  expect(result.records.map((record) => record.status)).toEqual(['accepted', 'failed']);
  expect(result.records[1].error?.code).toBe('IMPORT_FAILED');
  await desktopPage.screenshot({
    path: join(evidenceScreenshotDir, 'import-refusal-renderer.png'),
  });
});
