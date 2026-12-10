// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import type {
  ProjectHistoryOperation,
  ProjectHistoryResult,
} from '../../apps/desktop/src/shared/project-history';

const first = 'Human staged.txt';
const second = 'Agent staged.txt';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'agent-project-history' });
    writeFileSync(join(workspace.dir, first), 'initial first\r\n');
    writeFileSync(join(workspace.dir, second), 'initial second\n');
    workspace.git('add .');
    workspace.git('commit -m "Project history fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

test.use({ sidecarOwnership: 'electron' });

test('human and agent source control share the native index and exact commit selection', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  writeFileSync(join(workspace.dir, first), 'human first change\r\n');
  writeFileSync(join(workspace.dir, second), 'agent second change\n');
  await page.getByTestId('source-control-button').click();
  const panel = page.getByTestId('source-control-panel');
  const firstRow = panel.getByTestId('source-control-entry').filter({ hasText: first });
  const secondRow = panel.getByTestId('source-control-entry').filter({ hasText: second });
  await expect(firstRow).toBeVisible();
  await firstRow.click();
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => workspace.git('diff --cached --name-only')).toBe(first);
  const client = new Client({ name: 'e2e3215-project-history-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(operation: ProjectHistoryOperation) {
    const response = await client.callTool({
      name: 'project_history',
      arguments: { project: workspace.dir, operation },
    });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    const result = (response.structuredContent as { result: ProjectHistoryResult }).result;
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error(result.error);
    return result;
  }
  try {
    let result = await call({ kind: 'inspect' });
    expect(result.inspection.entries.find((entry) => entry.path === first)?.staged).toBe(true);
    await call({ kind: 'stage', expectedRevision: result.inspection.revision, paths: [second] });
    await expect(secondRow).toHaveAttribute('aria-pressed', 'true');
    result = await call({ kind: 'inspect' });
    await call({ kind: 'unstage', expectedRevision: result.inspection.revision, paths: [first] });
    await expect(firstRow).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => workspace.git('diff --cached --name-only')).toBe(second);
    const beforeHead = workspace.git('rev-parse HEAD').trim();
    await panel
      .getByTestId('commit-message-input')
      .fill('Human commits the agent staged selection');
    await panel.getByTestId('commit-button').click();
    await expect.poll(() => workspace.git('rev-parse HEAD').trim()).not.toBe(beforeHead);
    expect(
      execFileSync('git', ['show', `HEAD:${second}`], { cwd: workspace.dir, encoding: 'utf8' })
    ).toBe('agent second change\n');
    expect(
      execFileSync('git', ['show', `HEAD:${first}`], { cwd: workspace.dir, encoding: 'utf8' })
    ).toBe('initial first\r\n');
    expect(readFileSync(join(workspace.dir, first), 'utf8')).toBe('human first change\r\n');
    result = await call({ kind: 'inspect' });
    writeFileSync(join(workspace.dir, first), 'later outside edit');
    const stale = await client.callTool({
      name: 'project_history',
      arguments: {
        project: workspace.dir,
        operation: { kind: 'stage', expectedRevision: result.inspection.revision, paths: [first] },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_PROJECT_HISTORY');
    expect(workspace.git('diff --cached --name-only')).toBe('');
    expect(readFileSync(join(workspace.dir, first), 'utf8')).toBe('later outside edit');
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
