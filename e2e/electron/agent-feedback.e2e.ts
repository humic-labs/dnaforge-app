// @electron-lane linux

import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { randomUUID } from 'node:crypto';
import { expect, test as base } from './electron-fixtures';
import { resolveDevMcpStdioEntrypoint } from './helpers/mcp-stdio-launch';
import { createMcpTestClient } from './helpers/mcp-client-lifecycle';
import { listAllTools } from './helpers/mcp-tool-list';
import { jsonAttachment } from '../helpers/test-attachments';

type FeedbackIntake = {
  intake: string;
  readReports: () => Promise<Record<string, unknown>[]>;
  unavailable: () => Promise<void>;
};

const test = base.extend<{ feedbackIntake: FeedbackIntake }>({
  feedbackIntake: async ({ sidecarRuntime }, use) => {
    expect(sidecarRuntime.externallyOwned).toBe(false);
    const rows: Record<string, unknown>[] = [];
    let unavailable = false;
    const local = createServer(async (req, res) => {
      if (unavailable) {
        res.writeHead(503).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const duplicate = rows.some((row) => row.id === body.report_id);
      if (!duplicate) rows.push({ ...body, id: body.report_id });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, report_id: body.report_id, duplicate }));
    });
    try {
      await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
      const address = local.address();
      if (!address || typeof address === 'string') throw new Error('Missing intake address');
      const intake = process.env.FEEDBACK_ACCEPTANCE_URL ?? `http://127.0.0.1:${address.port}`;
      if (!['localhost', '127.0.0.1'].includes(new URL(intake).hostname))
        throw new Error('Synthetic reports require a loopback intake.');
      const readReports = async (): Promise<Record<string, unknown>[]> =>
        process.env.FEEDBACK_ACCEPTANCE_URL ? (await fetch(`${intake}/reports`)).json() : rows;
      await use({
        intake,
        readReports,
        unavailable: async () => {
          if (process.env.FEEDBACK_ACCEPTANCE_URL)
            await fetch(`${intake}/unavailable`, { method: 'POST' });
          else unavailable = true;
        },
      });
    } finally {
      if (local.listening) {
        await new Promise<void>((resolve, reject) =>
          local.close((error) => (error ? reject(error) : resolve()))
        );
      }
    }
  },
  electronLaunchConfig: async ({ feedbackIntake }, use) => {
    await use({
      isolateOperationRuntime: true,
      feedbackUrl: `${feedbackIntake.intake}/api/feedback`,
    });
  },
});
test.use({ sidecarOwnership: 'electron' });
test.describe.configure({ timeout: 180_000 });

test('external agent reports a telemetry-free bug, retrieves its receipt, and retries safely', async ({
  electronApp: app,
  feedbackIntake,
  userDataProfile,
}) => {
  const { intake, readReports } = feedbackIntake;
  const runtime = join(userDataProfile.path, 'operation-runtime');
  expect(app.process().exitCode).toBeNull();
  const clients: Client[] = [];
  try {
    if (process.env.FEEDBACK_ACCEPTANCE_URL) {
      const fixture = await (await fetch(`${intake}/fixture`)).json();
      expect(fixture).toMatchObject({
        kind: 'production-post-postgresql',
        fixtureId: expect.stringMatching(/^[a-f0-9]{32}$/),
      });
    }
    const connection = () => {
      const file = readdirSync(runtime).find((name) => name.endsWith('.connection.json'));
      if (!file) return null;
      const receipt: { url: string; session_token: string; operation_token: string } = JSON.parse(
        readFileSync(join(runtime, file), 'utf8')
      );
      return receipt;
    };
    const sidecar = () => connection()?.url ?? null;
    const nativeConnection = () => {
      const receipt = connection();
      if (!receipt) throw new Error('The owned app connection is unavailable.');
      return receipt;
    };
    await expect.poll(sidecar, { timeout: 60_000 }).not.toBeNull();
    const connect = async (scopes: string[]) => {
      const created = await fetch(`${sidecar()}/agent-grants/api-keys`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DNAForge-Session': nativeConnection().session_token,
          'X-DNAForge-Operation-Authority': nativeConnection().operation_token,
        },
        body: JSON.stringify({ label: 'Feedback acceptance', scopes }),
      });
      expect(created.status).toBe(200);
      const { apiKey } = await created.json();
      const client = createMcpTestClient({ name: 'e2e3389-feedback', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${sidecar()}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
        })
      );
      clients.push(client);
      return client;
    };

    const entrypoint = resolveDevMcpStdioEntrypoint();
    const client = createMcpTestClient({ name: 'e2e3389-default-local-client', version: '1' });
    clients.push(client);
    await client.connect(
      new StdioClientTransport({
        command: entrypoint.command,
        args: [entrypoint.args[0], '--cli', 'mcp'],
        cwd: entrypoint.cwd,
        env: { DNAFORGE_OPERATION_RUNTIME_DIR: runtime },
      })
    );
    expect((await listAllTools(client)).tools.map((tool) => tool.name)).toContain(
      'report_app_feedback'
    );
    const input = {
      observationId: randomUUID(),
      kind: 'bug',
      summary: 'Synthetic app action produces no result',
      description: 'Acceptance fixture: an app action failed without a telemetry event.',
      reproductionSteps: ['Run the synthetic action', 'Observe its missing result'],
      expected: 'A result or actionable error',
      actual: 'Neither is returned',
      toolName: 'synthetic_action',
      errorCode: 'SYNTHETIC_MISSING_RESULT',
    };
    const first = await client.callTool({ name: 'report_app_feedback', arguments: input });
    expect(first.isError, JSON.stringify(first)).not.toBe(true);
    const result = (
      first.structuredContent as {
        result: { reportId: string; status: string; duplicate: boolean };
      }
    ).result;
    expect(result).toMatchObject({ status: 'submitted', duplicate: false });
    expect(result.reportId).toMatch(/^[0-9a-f-]{36}$/);
    const saved = (await readReports()).filter((row) => row.id === result.reportId);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      message: expect.stringContaining('[Agent bug report]'),
      platform_info: `${process.platform} ${process.arch}`,
      user_agent: expect.stringMatching(/^DNAForge\/.+ Agent$/),
    });
    expect(saved[0].message).toContain('Observed: Neither is returned');
    expect(saved[0].app_version).toBeTruthy();

    const repeated = await client.callTool({ name: 'report_app_feedback', arguments: input });
    expect(repeated.isError, JSON.stringify(repeated)).not.toBe(true);
    expect((repeated.structuredContent as { result: unknown }).result).toMatchObject({
      reportId: result.reportId,
      duplicate: true,
    });
    expect((await readReports()).filter((row) => row.id === result.reportId)).toHaveLength(1);

    const recurrence = await client.callTool({
      name: 'report_app_feedback',
      arguments: { ...input, observationId: randomUUID() },
    });
    expect(recurrence.isError, JSON.stringify(recurrence)).not.toBe(true);
    expect(
      (recurrence.structuredContent as { result: { reportId: string } }).result.reportId
    ).not.toBe(result.reportId);
    expect(await readReports()).toHaveLength(2);

    const feedback = await client.callTool({
      name: 'report_app_feedback',
      arguments: {
        observationId: randomUUID(),
        kind: 'feedback',
        summary: 'Synthetic feedback',
        description: 'Make action recovery easier.',
      },
    });
    expect(feedback.isError, JSON.stringify(feedback)).not.toBe(true);
    expect(
      (await readReports()).some((row) => String(row.message).includes('[Agent feedback]'))
    ).toBe(true);
    if (process.env.FEEDBACK_ACCEPTANCE_URL)
      expect(await (await fetch(`${intake}/notifications`)).json()).toHaveLength(3);

    const reader = await connect(['read-workspace']);
    const refused = await reader.callTool({ name: 'report_app_feedback', arguments: input });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain('INSUFFICIENT_SCOPE');
    expect(await readReports()).toHaveLength(3);

    await feedbackIntake.unavailable();
    const failed = await client.callTool({
      name: 'report_app_feedback',
      arguments: {
        observationId: randomUUID(),
        kind: 'feedback',
        summary: 'Synthetic outage',
        description: 'This report cannot reach the intake.',
      },
    });
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).toContain('FEEDBACK_REJECTED');
    expect(await readReports()).toHaveLength(3);
    await test.info().attach(
      'agent-feedback-receipts',
      jsonAttachment(
        {
          receipt: result,
          reports: await readReports(),
          intake: process.env.FEEDBACK_ACCEPTANCE_URL
            ? 'production-route-postgresql'
            : 'http-double',
        },
        2
      )
    );
  } finally {
    for (const client of clients) await client.close().catch(() => undefined);
  }
});
