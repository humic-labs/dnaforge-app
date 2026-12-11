// @electron-lane linux
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { extractToolTraffic } from '../helpers/tool-failure-gate';
import { waitForWorkspaceReconcileIdle } from './helpers/openable-workspace-sequence';

interface SavedTask {
  id: string;
  revisionId: string;
  project: { root: string; id: string };
  document: {
    name: string;
    status: string;
    plan: unknown;
    deadline: unknown;
    completion: null | { actualAt: number; recordedAt: number; actor: string; schedule: unknown };
  };
}
async function work(page: Page, root: string) {
  return page.evaluate(async (workspaceRoot) => {
    const api = window.electronAPI as unknown as {
      workTasks: { query(input: unknown): Promise<{ tasks: SavedTask[] }> };
    };
    return (await api.workTasks.query({ workspaceRoot, state: 'all' })).tasks;
  }, root);
}

async function openAssignedProjectTasks(page: Page, root: string) {
  const tree = page.getByRole('tree', { name: 'Project files' });
  if (!(await tree.isVisible())) await page.getByTestId('files-button').click();
  await tree
    .locator(`[data-testid="project-root-menu-button"][data-project-path=${JSON.stringify(root)}]`)
    .click();
  await page.getByRole('menuitem', { name: /project history/i }).click();
  const schedule = page.getByTestId('project-home').getByTestId('work-project');
  await schedule.getByLabel('Filter by assignee').selectOption({ label: 'Assigned to me' });
  return schedule;
}

test('one task keeps independent dates and one completion through human, agent and restart', async ({
  page,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(120000);
  const schedule = await openAssignedProjectTasks(page, workspace.dir);
  await testInfo.attach('before-project-schedule', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await schedule.getByRole('button', { name: 'Add task', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const project = dialog.getByLabel('Project', { exact: true });
  if (await project.count()) await project.selectOption(workspace.dir);
  await dialog.getByLabel('Name', { exact: true }).fill('Review sequencing result');
  await dialog.getByLabel('Plan for', { exact: true }).fill('2026-11-18');
  await dialog.getByLabel('Due', { exact: true }).fill('2026-11-19');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('Saved', { exact: true })).toBeVisible();
  const [created] = await work(page, workspace.dir);
  expect(created).toBeDefined();
  expect(created.document).toMatchObject({
    name: 'Review sequencing result',
    status: 'todo',
    plan: { start: { kind: 'fixed', value: { kind: 'day', date: '2026-11-18' } } },
    deadline: { kind: 'fixed', value: { kind: 'day', date: '2026-11-19' } },
    completion: null,
  });
  await testInfo.attach('saved-task', {
    body: JSON.stringify(created, null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach('after-save', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(schedule.getByRole('button', { name: /Review sequencing result/ })).toBeVisible();

  await page.getByTestId('project-home-close').click();
  await page.getByTestId('appbar-ask-ai-button').click();
  const composer = page.getByTestId('chat-main-column');
  await expect(composer).toBeVisible();
  const operation = {
    project: workspace.dir,
    operation: {
      kind: 'complete',
      taskId: created.id,
      operationId: 'f14f9fe4-1500-43d3-8bcc-53e5b65f89fa',
      expectedRevisionId: created.revisionId,
    },
  };
  await setupCapturingToolLLM(
    page,
    [
      createToolCallSSE([{ name: 'work_tasks', input: operation }]),
      createToolCallSSE([{ name: 'work_tasks', input: operation }]),
      createTextSSE('The review is complete.'),
    ],
    undefined,
    composer
  );
  await sendWhenReady(
    page,
    'Complete Review sequencing result. Recover the same operation once to confirm its saved result.',
    composer
  );
  await approveExpectedToolMutations(page, ['work_tasks', 'work_tasks']);
  await expect(page.getByTestId('assistant-message').last()).toContainText(
    'The review is complete.',
    { timeout: 45000 }
  );
  const traffic = extractToolTraffic(await getCapturedToolRequests(page));
  const ids = [...new Set(traffic.calls.map((call) => call.id))];
  expect(ids).toHaveLength(2);
  expect(ids).not.toContain('');
  expect(traffic.calls.every((call) => call.name === 'work_tasks')).toBe(true);
  expect(new Set(traffic.results.map((result) => result.toolUseId))).toEqual(new Set(ids));
  const results = ids.map((id) => {
    const [first, ...history] = traffic.results.filter((result) => result.toolUseId === id);
    expect(first).toBeDefined();
    for (const entry of history) expect(entry).toEqual(first);
    return first!;
  });
  expect(results.every((result) => !result.isError)).toBe(true);
  expect(results.map((result) => JSON.parse(result.content))).toEqual([
    expect.objectContaining({ ok: true, replayed: false, outcome: 'changed' }),
    expect.objectContaining({ ok: true, replayed: true, outcome: 'changed' }),
  ]);
  const [completed] = await work(page, workspace.dir);
  expect(completed.id).toBe(created.id);
  expect(completed.document.status).toBe('done');
  expect(completed.document.plan).toEqual(created.document.plan);
  expect(completed.document.deadline).toEqual(created.document.deadline);
  expect(completed.document.completion?.actualAt).toBeLessThanOrEqual(
    completed.document.completion!.recordedAt
  );
  const files = readdirSync(join(workspace.dir, 'tasks')).filter((name) =>
    name.endsWith('.task.json')
  );
  expect(files).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(workspace.dir, 'tasks', files[0]), 'utf8'))).toMatchObject({
    id: created.id,
    status: 'done',
    completion: completed.document.completion,
  });

  const restarted = await relaunchElectron(workspace.dir);
  await waitForWorkspaceReconcileIdle(restarted, workspace.dir);
  const restartedSchedule = await openAssignedProjectTasks(restarted, workspace.dir);
  await restartedSchedule.getByLabel('Include finished', { exact: true }).check();
  await restartedSchedule.getByRole('button', { name: /Review sequencing result/ }).click();
  const reopened = restarted.getByRole('dialog');
  await expect(reopened.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible();
  await reopened.getByText('History', { exact: true }).click();
  await expect(reopened.getByRole('list').last()).toContainText('done');
  const history = await restarted.evaluate(
    async ({ workspaceRoot, taskId }) => {
      const api = window.electronAPI as unknown as {
        workTasks: {
          history(input: unknown): Promise<{ revisions: { document: { status: string } }[] }>;
        };
      };
      return api.workTasks.history({ workspaceRoot, taskId });
    },
    { workspaceRoot: workspace.dir, taskId: created.id }
  );
  expect(history.revisions.map((row) => row.document.status)).toEqual(['done', 'todo']);
  expect((await work(restarted, workspace.dir))[0].document.completion).toEqual(
    completed.document.completion
  );
  await testInfo.attach('after-restart', {
    body: await restarted.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('completion-history', {
    body: JSON.stringify(history, null, 2),
    contentType: 'application/json',
  });
});
