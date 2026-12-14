// @electron-lane linux
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

import {
  createNativeWorkflowProject,
  expect,
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test,
  workflowConsent,
} from './helpers/native-workflow-telemetry';

const SAVE = process.platform === 'darwin' ? 'Meta+s' : 'Control+s';

async function createNotebook(page: Page, workspaceRoot: string, title: string): Promise<void> {
  await page.evaluate(
    async ({ root, name }) => {
      const create: unknown = Reflect.get(
        Reflect.get(window, '__test') ?? {},
        'createNotebookArtifact'
      );
      if (typeof create !== 'function') throw new Error('Native notebook creation is unavailable');
      await create({
        workspaceRoot: root,
        parentPath: root,
        artifactTitle: name,
        artifactFileName: name,
      });
    },
    { root: workspaceRoot, name: title }
  );
  await expect(page.getByRole('tab', { name: new RegExp(title, 'u') })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'true', {
    timeout: 15_000,
  });
}

async function savedMarkdown(path: string, body: string): Promise<void> {
  await expect
    .poll(() => existsSync(path) && readFileSync(path, 'utf8'), {
      timeout: 20_000,
      message: 'the native Save never reached the Markdown file',
    })
    .toContain(body);
}

test('each native notebook Save reports the committed revision it saved', async ({
  page,
  workflowCollector,
}) => {
  test.setTimeout(120_000);
  const title = 'E2E4923_PRIVATE_NOTEBOOK';
  const firstBody = 'E2E4923PRIVATEFIRSTBODY';
  const secondBody = 'E2E4923PRIVATESECONDBODY';
  await workflowConsent(page);
  const root = await createNativeWorkflowProject(page, 'E2E4923_PRIVATE_PROJECT');
  await createNotebook(page, root, title);
  const markdownPath = join(root, title, `${title}.md`);
  const editor = page.locator('.ProseMirror');
  const committedOutcome = {
    action_phase: 'result',
    success: true,
    workflow_status: 'saved',
    record_write_status: 'written',
    record_projection_status: 'ready',
  };

  const firstCursor = workflowCollector.cursor();
  await editor.locator('p').last().click();
  await page.keyboard.insertText(firstBody);
  await page.keyboard.press(SAVE);
  await savedMarkdown(markdownPath, firstBody);
  const first = await nativeWorkflowResult(workflowCollector, firstCursor, {
    workflow: 'content',
    action: 'commit',
    outcome: 'notebook_committed',
  });
  expect(first).toMatchObject(committedOutcome);

  const secondCursor = workflowCollector.cursor();
  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(secondBody);
  await page.keyboard.press(SAVE);
  await savedMarkdown(markdownPath, secondBody);
  const second = await nativeWorkflowResult(workflowCollector, secondCursor, {
    workflow: 'content',
    action: 'commit',
    outcome: 'notebook_committed',
  });
  expect(second).toMatchObject(committedOutcome);
  expect(second.action_id).not.toBe(first.action_id);
  expect(second.artifact_correlation_id).not.toBe(first.artifact_correlation_id);

  await nativeWorkflowPrivacy(workflowCollector, [
    root,
    title,
    markdownPath,
    firstBody,
    secondBody,
  ]);
});
