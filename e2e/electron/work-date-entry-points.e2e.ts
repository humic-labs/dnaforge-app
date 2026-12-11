// @electron-lane linux
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import { expect, test } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';

interface TaskSnapshot {
  id: string;
  revisionId: string;
  document: {
    name: string;
    status: string;
    links: { projectId: string; resourceId: string; role?: string }[];
    deadline: unknown;
    recurrence: unknown;
    occurrences: { slot: string; schedule: unknown }[];
  };
  schedule: { deadline: { kind: string; value?: { kind: string; date?: string } } };
}

async function readTasks(page: Page, root: string): Promise<TaskSnapshot[]> {
  return page.evaluate(async (workspaceRoot) => {
    const api = window.electronAPI as unknown as {
      workTasks: { query(input: unknown): Promise<{ tasks: TaskSnapshot[] }> };
    };
    return (await api.workTasks.query({ workspaceRoot, state: 'all' })).tasks;
  }, root);
}

async function registry(page: Page) {
  if (!(await page.getByTestId('lims-registry-search').isVisible())) {
    if (!(await page.getByTestId('lims-registry-expand').isVisible()))
      await page.getByTestId('lims-button').click();
    await page.getByTestId('lims-registry-expand').click();
  }
  await expect(page.getByTestId('lims-registry-search')).toBeVisible();
}

async function makeRecord(page: Page, root: string, name: string, date: string) {
  const picker = await openRootAddPicker(page, root);
  await picker.getByRole('menuitem', { name: 'More Registry types…', exact: true }).click();
  await page
    .getByRole('menu', { name: 'More Registry types… actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  await page.getByTestId('schema-entity-type-schedule_record').click();
  const form = page.getByTestId('schema-entity-creation-form');
  await form.getByTestId('schema-entity-name-input').fill(name);
  await form.getByText('More details', { exact: true }).click();
  await form.getByTestId('schema-entity-field-reviewDay').fill(date);
  await form.getByRole('button', { name: 'Create Schedule record', exact: true }).click();
  await expect(form).toHaveCount(0);
}

test('Registry selection keeps one task linked to two records as the followed date and one repeat move', async ({
  page,
  workspace,
}, testInfo) => {
  test.setTimeout(150000);
  await registry(page);
  await page.getByRole('button', { name: 'Schemas', exact: true }).click();
  const manager = page.getByRole('region', { name: 'Registry schemas' });
  await manager.getByRole('button', { name: 'New schema', exact: true }).click();
  await manager.getByLabel('Schema name', { exact: true }).fill('Schedule record');
  await manager.getByRole('radio', { name: 'Independent record', exact: true }).check();
  await manager.getByRole('button', { name: 'Add field', exact: true }).click();
  await manager.getByLabel('Field 1 label', { exact: true }).fill('Review day');
  await manager.getByRole('combobox', { name: 'Field 1 type', exact: true }).click();
  await page
    .getByRole('listbox', { name: 'Field 1 type' })
    .getByRole('option', { name: 'Date', exact: true })
    .click();
  await manager.getByLabel('Review day project schedule role').selectOption('milestone');
  await manager.getByLabel('Review day project schedule time zone').fill('Europe/Paris');
  await manager.getByRole('button', { name: 'Create schema', exact: true }).click();
  await expect(manager.getByTestId('registry-schema-schedule_record')).toBeVisible();
  const root = workspace.dir;
  const first = 'Schedule plate A',
    second = 'Schedule plate B';
  await makeRecord(page, root, first, '2028-05-10');
  await makeRecord(page, root, second, '2028-05-24');
  await registry(page);
  await page.getByTestId('lims-registry-search').fill('Schedule plate');
  const rowA = page.getByTestId(/^lims-registry-row-/).filter({ hasText: first });
  const rowB = page.getByTestId(/^lims-registry-row-/).filter({ hasText: second });
  await expect(rowA).toBeVisible();
  await expect(rowB).toBeVisible();
  const prefix = 'lims-registry-row-';
  const firstId = (await rowA.getAttribute('data-testid'))!.slice(prefix.length);
  const secondId = (await rowB.getAttribute('data-testid'))!.slice(prefix.length);
  expect(firstId).not.toBe(secondId);
  await testInfo.attach('registry-before-linked-task', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByRole('button', { name: 'Select records', exact: true }).click();
  await rowA.getByRole('checkbox', { name: 'Select ' + first, exact: true }).check();
  await rowB.getByRole('checkbox', { name: 'Select ' + second, exact: true }).check();
  await page.getByTestId('lims-registry-sort-name').click();
  await page.getByRole('button', { name: 'Create linked task', exact: true }).click();
  const task = page.getByTestId('work-task-dialog');
  const taskName = 'Review scheduled plates';
  await task.getByLabel('Name', { exact: true }).fill(taskName);
  await task.getByRole('button', { name: 'Due date source' }).click();
  await task.getByRole('button', { name: first + ' · Review day', exact: true }).click();
  await task.getByLabel('Due source time zone').fill('Europe/Paris');
  await task.getByLabel('Due offset direction').selectOption('-1');
  await task.getByLabel('Due offset', { exact: true }).fill('2');
  await task.getByLabel('Repeat frequency').selectOption('weekly');
  await task.getByLabel('First occurrence', { exact: true }).fill('2028-05-03');
  await task.getByLabel('Occurrence limit').fill('4');
  await task.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(task.getByText('Saved', { exact: true })).toBeVisible();
  const results = await readTasks(page, root);
  expect(results).toHaveLength(1);
  const accepted = results[0];
  expect(accepted.document.links.map((link) => link.resourceId).sort()).toEqual(
    [firstId, secondId].sort()
  );
  expect(accepted.document.deadline).toMatchObject({
    kind: 'relative',
    source: { resourceId: firstId, role: 'reviewDay', zone: 'Europe/Paris' },
    offset: { unit: 'days', amount: -2 },
  });
  expect(accepted.schedule.deadline).toMatchObject({
    kind: 'resolved',
    value: { kind: 'day', date: '2028-05-08' },
  });
  expect(accepted.document.recurrence).toMatchObject({ frequency: 'weekly', count: 4 });
  await task.getByRole('button', { name: 'Close', exact: true }).click();

  await rowA.click();
  const details = page.getByTestId('lims-registry-preview').getByTestId('entity-details-panel');
  await details.getByRole('button', { name: 'Edit Review day', exact: true }).click();
  const date = details.getByLabel('Review day', { exact: true });
  await date.fill('2028-05-12');
  await date.press('Tab');
  await details.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect
    .poll(async () => (await readTasks(page, root))[0].schedule.deadline.value?.date)
    .toBe('2028-05-10');
  expect((await readTasks(page, root))[0].revisionId).toBe(accepted.revisionId);
  const linkedWork = details.getByTestId('work-record');
  await linkedWork.getByLabel('Filter by assignee').selectOption({ label: 'Assigned to me' });
  await linkedWork.getByRole('button', { name: new RegExp(taskName) }).click();
  await task.getByText('Occurrences', { exact: true }).click();
  await task.getByLabel('Occurrence month').fill('2028-05');
  const slot = task.getByRole('listitem').filter({ hasText: '2028-05-10 · To do' });
  await slot.getByRole('button', { name: 'Move', exact: true }).click();
  await task.getByLabel('Occurrence plan', { exact: true }).fill('2028-05-11');
  await task.getByRole('button', { name: 'Save occurrence', exact: true }).click();
  await expect
    .poll(async () => (await readTasks(page, root))[0].document.occurrences)
    .toMatchObject([
      {
        slot: '2028-05-10',
        schedule: { start: { kind: 'resolved', value: { date: '2028-05-11' } } },
      },
    ]);
  await testInfo.attach('registry-linked-task-and-occurrence', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

function savedTaskReferences(path: string): string[] {
  const markdown = readFileSync(notebookPackagePaths(path).markdownPath, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((key) => [
      key,
      readFileSync(join(path, key), 'utf8'),
    ])
  );
  const found: string[] = [];
  interface SavedNode {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: SavedNode[];
    marks?: { type?: string; attrs?: Record<string, unknown> }[];
  }
  function visit(node: SavedNode) {
    const href = node.attrs?.referenceUri;
    if (
      node.type === 'mention' &&
      typeof href === 'string' &&
      href.startsWith('dnaforge-chat://work-task/')
    )
      found.push(href);
    for (const mark of node.marks ?? []) {
      const target = mark.attrs?.href;
      if (
        mark.type === 'link' &&
        typeof target === 'string' &&
        target.startsWith('dnaforge-chat://work-task/')
      )
        found.push(target);
    }
    node.content?.forEach(visit);
  }
  visit(parseNotebookMarkdown({ markdown, payloads }).content);
  return found;
}

test('a saved notebook checklist task survives reference undo, a fresh placement, and relaunch', async ({
  page,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(120000);
  const title = 'Schedule notebook';
  const taskName = 'Review measurement log';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const rename = page.getByTestId('file-tree-rename-input');
  await rename.fill(title);
  await rename.press('Enter');
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await editor.fill(taskName);
  await editor.getByText(taskName, { exact: true }).click();
  await page.getByRole('button', { name: 'Task List', exact: true }).click();
  const checklist = editor.locator('ul[data-type="taskList"]');
  await expect(checklist).toContainText(taskName);
  await expect(checklist.getByRole('checkbox')).not.toBeChecked();
  await checklist.getByText(taskName, { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await testInfo.attach('notebook-checklist-before-task', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByRole('button', { name: 'Link task', exact: true }).click();
  await page.getByRole('button', { name: 'Create from checklist item', exact: true }).click();
  const task = page.getByTestId('work-task-dialog');
  await expect(task.getByLabel('Name', { exact: true })).toHaveValue(taskName);
  await task.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(task.getByText(/Task saved/)).toBeVisible();
  await task.getByRole('button', { name: 'Close', exact: true }).click();
  const chip = editor.getByTestId('work-task-reference');
  await expect(chip).toHaveText(new RegExp(taskName));
  const [created] = await readTasks(page, workspace.dir);
  expect(created.document.links).toEqual([expect.objectContaining({ role: 'notebook' })]);
  const firstHref = await chip
    .locator('xpath=ancestor::*[@data-reference-uri][1]')
    .getAttribute('data-reference-uri');
  expect(firstHref).toContain('/' + encodeURIComponent(created.id) + '/');
  await checklist.getByText(taskName, { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+s');
  const path = join(workspace.dir, title);
  await expect.poll(() => savedTaskReferences(path)).toEqual([firstHref]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(chip).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => savedTaskReferences(path)).toEqual([]);
  expect((await readTasks(page, workspace.dir)).map((item) => item.id)).toEqual([created.id]);

  await checklist.getByText(taskName, { exact: true }).click();
  await page.getByRole('button', { name: 'Link task', exact: true }).click();
  const linkDialog = page.getByRole('dialog', { name: 'Link notebook task' });
  await linkDialog.getByRole('searchbox', { name: 'Find existing task' }).fill(taskName);
  await linkDialog.getByRole('button', { name: taskName, exact: true }).click();
  await expect(chip).toHaveCount(1);
  const replacement = await chip
    .locator('xpath=ancestor::*[@data-reference-uri][1]')
    .getAttribute('data-reference-uri');
  expect(replacement).toContain('/' + encodeURIComponent(created.id) + '/');
  expect(replacement).not.toBe(firstHref);
  await checklist.getByText(taskName, { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => savedTaskReferences(path)).toEqual([replacement]);

  const reopened = await relaunchElectron(workspace.dir);
  await reopened.getByRole('treeitem', { name: title, exact: true }).dblclick();
  const body = reopened.getByTestId('notebook-editor-body');
  await expect(body.getByRole('checkbox')).not.toBeChecked();
  const savedChip = body.getByTestId('work-task-reference');
  await expect(savedChip).toHaveCount(1);
  await expect(savedChip).toHaveAttribute('aria-label', taskName + ', Task');
  await testInfo.attach('notebook-task-reference-after-restart', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
  await savedChip.click();
  await expect(
    reopened.getByTestId('work-task-dialog').getByLabel('Name', { exact: true })
  ).toHaveValue(taskName);
  expect(
    (await readTasks(reopened, workspace.dir)).map((item) => ({
      id: item.id,
      status: item.document.status,
    }))
  ).toEqual([{ id: created.id, status: 'todo' }]);
});
