// @electron-lane linux

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { TrackViewCommandResult } from '@waypoint/domain-services';
import type { Locator, Page } from '@playwright/test';
import { test, expect, fileTreeItemByName, selectSettingsSection } from './electron-fixtures';
import { waitForAgentCallerReady } from './helpers/agent-caller-ready';
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { prepareEntityReferenceRow } from '../../apps/desktop/src/shared/entity-reference-ipc';
import { projectResourceReferenceHref } from '../../apps/desktop/src/shared/project-resource-reference';
import { savedReferenceHref } from '../../apps/desktop/src/shared/saved-reference-url';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';

test.use({ sidecarOwnership: 'electron' });

async function appearance(chip: Locator) {
  return chip.evaluate(async (node) => {
    node.getBoundingClientRect();
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
    const style = getComputedStyle(node);
    return {
      fill: style.backgroundColor,
      color: style.color,
      border: [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ],
      radius: style.borderTopLeftRadius,
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      gap: style.gap,
      leadingIcon: Boolean(node.firstElementChild?.querySelector('svg')),
    };
  });
}

async function capture(page: Page, name: string, state: unknown) {
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  await test
    .info()
    .attach(`${name}-state`, { body: JSON.stringify(state), contentType: 'application/json' });
}

test('references share the approved stroke-free appearance and saved Track View identity', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  const failedRequests: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400 && /\/external\/|\/genome\/|\/tiles\//u.test(response.url()))
      failedRequests.push(`${response.status()} ${response.url()}`);
  });
  await waitForAgentCallerReady(page);
  const relativeView = 'views/Whole-genome pileup.dnaforge-track-view.json';
  const fasta = join(workspace.dir, 'Synthetic reference.fa');
  const signal = join(workspace.dir, 'Measured signal.bw');
  mkdirSync(join(workspace.dir, 'views'), { recursive: true });
  writeFileSync(fasta, `>chr1\n${'ACGT'.repeat(250)}\n>chr2\n${'AGCT'.repeat(500)}\n`);
  copyFileSync(resolve('e2e/electron/fixtures/agent-track-view-signal.bw'), signal);
  const imported = await page.evaluate(
    (sourcePath) =>
      window.electronAPI.referenceAssets.importLocal({
        operationId: 'e2e5156-reference',
        themeMode: 'light',
        sourcePath,
      }),
    fasta
  );
  expect(imported.status).toBe('ready');
  if (imported.status !== 'ready') throw new Error('The native reference import did not complete.');
  const client = new Client({ name: 'e2e5156-reference-chip-proof', version: '1.0.0' });
  await client.connect(
    await createElectronMcpStdioTransport(page, { sessionAuthority: 'snapshot' })
  );
  let response: Awaited<ReturnType<typeof client.callTool>>;
  try {
    response = await client.callTool({
      name: 'track_views',
      arguments: {
        operation: 'create',
        project: workspace.dir,
        referenceId: imported.entry.id,
        requestId: 'e2e5156-view',
        name: 'Whole-genome pileup',
        path: relativeView,
        viewport: { chrom: 'chr2', start0: 0, end0: 100 },
        tracks: [
          {
            source: { kind: 'path', path: signal },
            format: 'bigwig',
            label: 'Measured signal',
            color: '#d97706',
            heightPx: 120,
            range: { min: 0, max: 12 },
          },
        ],
      },
    });
  } finally {
    await client.close();
  }
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response.structuredContent, JSON.stringify(response)).toMatchObject({ ok: true });
  const view = (response.structuredContent as { result: TrackViewCommandResult }).result;
  if (view.operation === 'references')
    throw new Error('The native owner returned no saved Track View.');
  await test.info().attach('native-view-producer-result', {
    body: JSON.stringify(view),
    contentType: 'application/json',
  });
  const rootName = await page.evaluate((rootPath) => {
    const roots = (
      window as unknown as {
        __workspaceStore: { getState(): { folders: Array<{ path: string; name: string }> } };
      }
    ).__workspaceStore.getState().folders;
    const root = roots.find((folder) => folder.path === rootPath);
    if (!root) throw new Error('The fixture project is not mounted.');
    return root.name;
  }, workspace.dir);
  const legacyHref = `dnaforge-chat://workspace/${encodeURIComponent(rootName)}/${relativeView.split('/').map(encodeURIComponent).join('/')}`;
  await expect
    .poll(() =>
      page.evaluate(
        (href) => window.electronAPI.fs.resolveProjectResourceReference(href),
        legacyHref
      )
    )
    .toMatchObject({
      reference: { kind: 'entity' },
      entityType: 'track-view',
      path: view.path,
      workspaceRoot: workspace.dir,
    });
  const resource = await page.evaluate(
    (href) => window.electronAPI.fs.resolveProjectResourceReference(href),
    legacyHref
  );
  const boundHref = projectResourceReferenceHref(resource.reference);
  const pathHref = projectResourceReferenceHref({
    kind: 'path',
    projectId: resource.reference.projectId,
    path: relativeView,
    resourceKind: 'file',
  });
  await capture(page, 'native-reference-fixture-identities', {
    view,
    resource,
    boundHref,
    pathHref,
    legacyHref,
  });
  const reference = prepareEntityReferenceRow({
    entityType: 'file',
    displayLabel: 'Saved pileup reference',
    source: 'ai',
    locator: `git://${rootName}/${relativeView}`,
    workspaceScope: `folders:${JSON.stringify([workspace.dir])}`,
    workspaceRootPath: workspace.dir,
  });
  await page.evaluate((row) => window.electronAPI.db.createEntityReference(row), reference);
  const referenceHref = savedReferenceHref(reference.id);
  const sourceIdentity = await waitForScientificSequenceIdentity(
    page,
    workspace.dir,
    workspace.gbFile
  );
  const notebook = await page.evaluate(
    async ({ workspaceRoot, boundHref, referenceHref, sourcePath, sourceId }) => {
      const created = await window.electronAPI.notebook.create({
        title: 'Reference chip parity',
        workspaceRoot,
        requestId: 'e2e5156-notebook',
      });
      if (created.status !== 'created') throw new Error(JSON.stringify(created));
      const edited = await window.electronAPI.notebook.execute({
        documentId: created.snapshot.documentId,
        expectedRevision: created.snapshot.revision,
        operation: {
          kind: 'splice-blocks',
          index: 0,
          deleteCount: 1,
          blocks: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Source ' },
                {
                  type: 'mention',
                  attrs: {
                    entityType: 'sequence',
                    label: 'pUC19',
                    path: sourcePath,
                    entityId: sourceId,
                  },
                },
              ],
            },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'mention',
                  attrs: {
                    entityType: 'reference',
                    label: 'Bound pileup',
                    referenceUri: boundHref,
                  },
                },
              ],
            },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'mention',
                  attrs: {
                    entityType: 'reference',
                    label: 'Saved pileup reference',
                    referenceUri: referenceHref,
                  },
                },
              ],
            },
          ],
        },
      });
      return window.electronAPI.notebook.execute({
        documentId: edited.documentId,
        expectedRevision: edited.revision,
        operation: { kind: 'save' },
      });
    },
    {
      workspaceRoot: workspace.dir,
      boundHref,
      referenceHref,
      sourcePath: sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile),
      sourceId: sourceIdentity.documentId,
    }
  );
  const files = page.getByTestId('files-sidebar');
  if (!(await files.isVisible())) await page.getByTestId('files-button').click();
  await expect(files).toBeVisible();
  const notebookRow = fileTreeItemByName(page, 'Reference chip parity');
  await expect(notebookRow).toBeVisible();
  await notebookRow.dblclick();
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible();
  const notebookChips = editor.getByTestId('mention-chip');
  await expect(notebookChips).toHaveCount(3);
  for (const chip of await notebookChips.all()) {
    await expect(chip).not.toHaveAttribute('aria-busy', 'true');
    await expect(chip).not.toHaveAttribute('aria-disabled', 'true');
  }
  const notebookMarkdown = notebookPackagePaths(notebook.path).markdownPath;
  const notebookBytes = readFileSync(notebookMarkdown);
  const viewBytes = readFileSync(view.path);
  const notebookPresentations: Record<string, Awaited<ReturnType<typeof appearance>>[]> = {};
  for (const theme of ['light', 'dark'] as const) {
    await selectSettingsSection(page, 'appearance');
    await page.getByTestId(`theme-toggle-${theme}`).click();
    await page.getByTestId('files-button').click();
    await expect(editor).toBeVisible();
    await page.mouse.move(0, 0);
    const styles = await Promise.all((await notebookChips.all()).map(appearance));
    notebookPresentations[theme] = styles;
    await capture(page, `notebook-${theme}`, {
      styles,
      notebookId: notebook.documentId,
      referenceId: reference.id,
      viewId: view.documentId,
    });
    for (let index = 0; index < styles.length; index++) {
      expect
        .soft(styles[index].border, `notebook ${theme} chip ${index}`)
        .toEqual(['0px', '0px', '0px', '0px']);
      expect.soft(styles[index].leadingIcon, `notebook ${theme} chip ${index}`).toBe(true);
      await notebookChips.nth(index).hover();
      expect
        .soft((await appearance(notebookChips.nth(index))).border)
        .toEqual(['0px', '0px', '0px', '0px']);
    }
    expect.soft(await notebookChips.nth(0).getAttribute('data-entity-type')).toBe('sequence');
    await expect.soft(notebookChips.nth(0).getByTestId('mention-chip-label')).toHaveText('pUC19');
    for (const chip of [notebookChips.nth(1), notebookChips.nth(2)]) {
      expect.soft(await chip.getAttribute('data-entity-type')).toBe('track-view');
      expect.soft(await chip.locator('[data-icon="genome-assembly"]').count()).toBe(1);
    }
  }
  const conversationId = crypto.randomUUID();
  const legacyAssistantId = crypto.randomUUID();
  const assistantId = crypto.randomUUID();
  const legacyAnswer = ['Legacy saved Track View reference', `[Legacy pileup](${legacyHref})`].join(
    '\n\n'
  );
  const answer = [
    'Saved Track View references',
    `[Bound pileup](${boundHref})`,
    `[Path pileup](${pathHref})`,
    `[Saved pileup reference](${referenceHref})`,
  ].join('\n\n');
  await page.evaluate(
    async ({
      conversationId,
      legacyAssistantId,
      legacyAnswer,
      assistantId,
      answer,
      workspacePath,
      referenceId,
    }) => {
      const now = Date.now();
      const db = window.electronAPI.db;
      await db.execute(
        'INSERT INTO conversations (id,title,workspace_path,created_at,updated_at) VALUES(?,?,?,?,?)',
        [conversationId, 'Reference chip parity', workspacePath, now, now]
      );
      await db.execute(
        "INSERT INTO messages(id,conversation_id,turn_id,role,content,tool_name,tool_call_id,created_at) VALUES(?,?,NULL,'user',?,NULL,NULL,?),(?,?,NULL,'assistant',?,NULL,NULL,?),(?,?,NULL,'user',?,NULL,NULL,?),(?,?,NULL,'assistant',?,NULL,NULL,?)",
        [
          crypto.randomUUID(),
          conversationId,
          'Show my saved Track Views.',
          now,
          legacyAssistantId,
          conversationId,
          legacyAnswer,
          now + 1,
          crypto.randomUUID(),
          conversationId,
          'Show the canonical and saved references too.',
          now + 2,
          assistantId,
          conversationId,
          answer,
          now + 3,
        ]
      );
      await db.execute(
        'INSERT INTO message_references(message_id,reference_id,position) VALUES(?,?,0)',
        [assistantId, referenceId]
      );
      const app = window as unknown as {
        __chatStore: { getState(): { loadConversations(): Promise<void> } };
        __test: { openChatTab(): void };
      };
      await app.__chatStore.getState().loadConversations();
      app.__test.openChatTab();
    },
    {
      conversationId,
      legacyAssistantId,
      legacyAnswer,
      assistantId,
      answer,
      workspacePath: workspace.dir,
      referenceId: reference.id,
    }
  );
  await page.getByTestId('ai-history-button').click();
  await page
    .getByRole('button', { name: 'Open conversation: Reference chip parity', exact: true })
    .click();
  const assistant = page
    .getByTestId('assistant-message')
    .filter({ hasText: 'Saved Track View references' });
  await expect(assistant).toBeVisible();
  const legacyAssistant = page
    .getByTestId('assistant-message')
    .filter({ hasText: 'Legacy saved Track View reference' });
  await expect(legacyAssistant).toBeVisible();
  const legacy = legacyAssistant.locator('[data-testid^="inline-workspace-chip-"]');
  const bound = assistant
    .locator('[data-testid^="inline-project-resource-chip-"]')
    .filter({ hasText: 'Bound pileup' });
  const path = assistant
    .locator('[data-testid^="inline-project-resource-chip-"]')
    .filter({ hasText: 'Path pileup' });
  const durable = assistant.getByTestId(`ref-chip-${reference.id}`).first();
  const chatChips = [legacy, bound, path, durable];
  for (const chip of chatChips) {
    await expect(chip).toBeVisible();
    await expect(chip).not.toHaveAttribute('aria-busy', 'true');
    await expect(chip).not.toHaveAttribute('aria-disabled', 'true');
  }
  for (const theme of ['light', 'dark'] as const) {
    await selectSettingsSection(page, 'appearance');
    await page.getByTestId(`theme-toggle-${theme}`).click();
    await page.getByTestId('files-button').click();
    await page.mouse.move(0, 0);
    const styles = await Promise.all(chatChips.map(appearance));
    await capture(page, `chat-${theme}`, {
      styles,
      notebookStyles: notebookPresentations[theme],
      answer,
      legacyAnswer,
      assistantId,
      legacyAssistantId,
      viewId: view.documentId,
    });
    for (let index = 0; index < chatChips.length; index++) {
      const chip = chatChips[index];
      expect
        .soft(styles[index].border, `chat ${theme} chip ${index}`)
        .toEqual(['0px', '0px', '0px', '0px']);
      expect.soft(styles[index]).toEqual(notebookPresentations[theme][0]);
      expect.soft(await chip.getAttribute('data-entity-type')).toBe('track-view');
      expect.soft(await chip.locator('[data-icon="genome-assembly"]').count()).toBe(1);
      await chip.hover();
      expect.soft((await appearance(chip)).border).toEqual(['0px', '0px', '0px', '0px']);
    }
  }
  await legacy.click();
  await expect(page.getByTestId('files-sidebar')).toBeVisible();
  await expect(page.locator(`[data-entry-path=${JSON.stringify(view.path)}]`)).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await bound.click();
  await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
    'data-coordinate-ready',
    'true',
    { timeout: 60_000 }
  );
  await expect(page.getByRole('checkbox', { name: 'Show Measured signal' })).toBeChecked();
  await expect
    .poll(() =>
      page.evaluate(
        (documentId) =>
          Object.values(window.__test!.getCanvasStore().panels).some((panel) =>
            panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === documentId)
          ),
        view.documentId
      )
    )
    .toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate((trackId) => {
          const renderer = (
            window as unknown as {
              __webglRenderer?: {
                getTrackDiagnostics(id: string): { mode?: string; barCount?: number } | null;
              };
            }
          ).__webglRenderer;
          const signal = renderer?.getTrackDiagnostics(trackId);
          return signal?.mode === 'signal' ? (signal.barCount ?? 0) : 0;
        }, view.tracks[0].trackId),
      { timeout: 60_000 }
    )
    .toBeGreaterThan(0);
  for (const chip of [path, durable]) {
    await chip.click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true'
    );
    await expect(assistant).toBeVisible();
  }
  const persisted = await page.evaluate(
    (messageId) =>
      window.electronAPI.db.select<Array<{ content: string; entityType: string; locator: string }>>(
        'SELECT m.content, er.entity_type AS entityType, er.locator FROM messages m JOIN message_references mr ON mr.message_id=m.id JOIN entity_references er ON er.id=mr.reference_id WHERE m.id=?',
        [messageId]
      ),
    assistantId
  );
  expect(persisted).toEqual([{ content: answer, entityType: 'file', locator: reference.locator }]);
  const legacyPersisted = await page.evaluate(
    (messageId) =>
      window.electronAPI.db.select<Array<{ content: string; referenceId: string | null }>>(
        'SELECT m.content, mr.reference_id AS referenceId FROM messages m LEFT JOIN message_references mr ON mr.message_id=m.id WHERE m.id=?',
        [messageId]
      ),
    legacyAssistantId
  );
  expect(legacyPersisted).toEqual([{ content: legacyAnswer, referenceId: null }]);
  expect(readFileSync(notebookMarkdown)).toEqual(notebookBytes);
  expect(readFileSync(view.path)).toEqual(viewBytes);
  await capture(page, 'opened-track-view', {
    persisted,
    legacyPersisted,
    documentId: view.documentId,
    errors,
    failedRequests,
  });
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(failedRequests).toEqual([]);
});
