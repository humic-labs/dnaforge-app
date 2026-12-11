// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { basename, join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  buildPrimerArtifact,
  parsePrimerArtifact,
} from '../../apps/desktop/src/features/primers/public/primer-artifact';
import { parseIdtOligoNotation } from '../../apps/desktop/src/features/primers/public/oligo-modifications';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { restoreCapturedScientificWorkspace } from './fixtures/captured-scientific-workspace';
import { standaloneGenBankTest } from './fixtures/standalone-genbank';

async function openPrimerNameEditor(page: Page) {
  await page.getByRole('button', { name: 'Edit Name', exact: true }).click();
  return page.getByRole('textbox', { name: 'Name', exact: true });
}

standaloneGenBankTest(
  'ordinary primer Save accepts exact chemistry and history before file delivery and reopens accepted data over an external working edit',
  async ({ page, workspace, relaunchElectron }) => {
    const errors: string[] = [];
    const observe = (window: typeof page) => {
      window.on('pageerror', (error) => errors.push(error.message));
      window.on('console', (message) => {
        if (message.type() === 'error' && /scientific|primer|reconcile/iu.test(message.text()))
          errors.push(message.text());
      });
    };
    observe(page);
    const row = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
    const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
    const resourceId = 'native-editor-primer';
    const path = `${resourceId}.primer.json`;
    const artifactPath = join(workspace.dir, path);
    const parsed = parseIdtOligoNotation('/5Phos/ACGTACGTACGTACGTACGT/3SpC3/', {
      orderType: 'dna',
    });
    expect(parsed.errors).toEqual([]);
    const artifact = await buildPrimerArtifact({
      id: resourceId,
      catalogNumber: 'PR-000093',
      name: 'Modified screening oligo',
      sequence: parsed.bases,
      oligo: parsed.composition,
      workspaceRoot: workspace.dir,
      artifactPath,
      source: 'manual',
      notes: 'Preserve the recorded calculation and supplier metadata.',
    });
    const original =
      JSON.stringify(
        {
          ...artifact,
          sequence: { ...artifact.sequence, supplierSequenceNote: 'retained' },
          computed: { ...artifact.computed, supplierResultNote: { instrument: 'archived' } },
          supplierMetadata: { origin: 'fixture import', lot: 'retained' },
        },
        null,
        2
      ) + '\n';
    const sequence = readFileSync(workspace.gbFile, 'utf8');
    const imported = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.submit(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          operationId: 'enroll-primer-editor',
          expectedHead: null,
          source: {
            kind: 'documents' as const,
            entries: [
              { resourceId, path, representation: { format: 'primer-v2', text: original } },
              {
                resourceId: row.documentId,
                path: basename(workspace.gbFile),
                representation: { format: 'genbank-v1', text: sequence },
              },
            ],
          },
        },
      }
    );
    expect(imported.delivery).toMatchObject({ kind: 'complete' });
    await page.evaluate((root) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot: root },
        })
      );
    }, workspace.dir);
    const before = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.list(input),
      {
        workspaceRoot: workspace.dir,
        request: { workspace: identity },
      }
    );
    const originalRevision = before.entries.find(
      (entry) => entry.resourceId === resourceId
    )!.revisionId;
    await fileTreeItemByName(page, path).dblclick();
    const nameEditor = await openPrimerNameEditor(page);
    await expect(nameEditor).toHaveValue(artifact.name);
    await nameEditor.fill('Renamed screening oligo');
    await page.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__test!.getCanvasState()
            .panels.flatMap((panel) => panel.tabs)
            .some(
              (tab) =>
                tab.type === 'primer' && tab.label === 'Renamed screening oligo' && !tab.isDirty
            )
        )
      )
      .toBe(true);
    await expect
      .poll(
        async () =>
          (
            await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
              workspaceRoot: workspace.dir,
              request: { workspace: identity },
            })
          ).head
      )
      .not.toBe(before.head);
    const renamedEditor = await openPrimerNameEditor(page);
    await expect(renamedEditor).toHaveValue('Renamed screening oligo');
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__test!.getCanvasState()
            .panels.flatMap((panel) => panel.tabs)
            .some(
              (tab) =>
                tab.type === 'primer' && tab.label === 'Renamed screening oligo' && !tab.isDirty
            )
        )
      )
      .toBe(true);
    const current = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.list(input),
      {
        workspaceRoot: workspace.dir,
        request: { workspace: identity },
      }
    );
    const accepted = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: { workspace: identity, resourceId },
      }
    );
    expect(accepted?.representation?.text).toBe(readFileSync(artifactPath, 'utf8'));
    const saved = JSON.parse(accepted!.representation!.text);
    expect(saved).toMatchObject({
      artifactRevision: 2,
      name: 'Renamed screening oligo',
      oligo: artifact.oligo,
      sequence: { supplierSequenceNote: 'retained' },
      computed: { ...artifact.computed, supplierResultNote: { instrument: 'archived' } },
      supplierMetadata: { origin: 'fixture import', lot: 'retained' },
    });
    expect(current.entries.find((entry) => entry.resourceId === row.documentId)?.revisionId).toBe(
      before.entries.find((entry) => entry.resourceId === row.documentId)?.revisionId
    );
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sequence);

    await renamedEditor.fill('Final screening oligo');
    await page.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect
      .poll(async () => parsePrimerArtifact(readFileSync(artifactPath, 'utf8')).name)
      .toBe('Final screening oligo');
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__test!.getCanvasState()
            .panels.flatMap((panel) => panel.tabs)
            .some(
              (tab) =>
                tab.type === 'primer' && tab.label === 'Final screening oligo' && !tab.isDirty
            )
        )
      )
      .toBe(true);
    writeFileSync(artifactPath, 'external unsubmitted working edit\n');
    const { app: reopenedApp, page: reopened } = await relaunchElectron(undefined, 'window');
    observe(reopened);
    await fileTreeItemByName(reopened, path).dblclick();
    await expect(await openPrimerNameEditor(reopened)).toHaveValue('Final screening oligo');
    expect(readFileSync(artifactPath, 'utf8')).toBe('external unsubmitted working edit\n');
    const historical = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: { workspace: identity, resourceId, revisionId: originalRevision },
      }
    );
    expect(historical?.representation?.text).toBe(original);
    const registry = await readLimsEntityProjectionById(reopenedApp, resourceId).then((rows) =>
      rows.map(({ name }) => ({ name }))
    );
    expect(registry).toEqual([{ name: 'Final screening oligo' }]);
    expect(errors).toEqual([]);
  }
);

const savedProjectTest = test.extend({
  userDataProfile: async ({ userDataProfile, workspace }, use) => {
    const captureRoot = process.env.DNAFORGE_SCIENTIFIC_SAVE_CAPTURE;
    if (captureRoot)
      restoreCapturedScientificWorkspace(captureRoot, workspace, userDataProfile.path);
    await use(userDataProfile);
  },
});

savedProjectTest(
  'ordinary primer Save on a saved scientific project preserves other records and historical bytes',
  async ({ page, workspace }, testInfo) => {
    savedProjectTest.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await expect
      .poll(() =>
        page.evaluate(async (root) => {
          try {
            const token = await window.electronAPI.fs.beginWorkspaceMutation(root, undefined, true);
            await window.electronAPI.fs.endWorkspaceMutation(token);
            return true;
          } catch (error) {
            if (
              error instanceof Error &&
              error.message.endsWith('WORKSPACE_MUTATION_WAIT_ALREADY_PENDING')
            )
              return false;
            throw error;
          }
        }, workspace.dir)
      )
      .toBe(true);
    const owner = await page.evaluate(
      async (root) =>
        (
          await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
            'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
            [root]
          )
        )[0],
      workspace.dir
    );
    const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
    const list = () =>
      page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
        workspaceRoot: workspace.dir,
        request: { workspace: identity },
      });
    let before = await list();
    if (!before.head) {
      const path = 'saved-project-editor.primer.json';
      const artifact = await buildPrimerArtifact({
        id: 'saved-project-editor-primer',
        catalogNumber: 'PR-000094',
        name: 'Saved project screening oligo',
        sequence: 'ACGTACGTACGTACGTACGT',
        workspaceRoot: workspace.dir,
        artifactPath: join(workspace.dir, path),
        source: 'manual',
      });
      expect(
        await page.evaluate((input) => window.electronAPI.scientificObjects.submit(input), {
          workspaceRoot: workspace.dir,
          request: {
            workspace: identity,
            operationId: 'enroll-saved-project-editor',
            expectedHead: null,
            source: {
              kind: 'documents' as const,
              entries: [
                {
                  resourceId: artifact.id,
                  path,
                  representation: {
                    format: 'primer-v2' as const,
                    text: `${JSON.stringify(artifact, null, 2)}\n`,
                  },
                },
              ],
            },
          },
        })
      ).toMatchObject({ delivery: { kind: 'complete' } });
      await page.evaluate(
        (root) =>
          window.dispatchEvent(
            new CustomEvent('waypoint:workspace-files-changed', {
              detail: { workspaceRoot: root },
            })
          ),
        workspace.dir
      );
      before = await list();
    }
    const boundIds = new Set(
      before.entries.flatMap((entry) =>
        entry.document.kind === 'primer-binding' ? [entry.document.primerId] : []
      )
    );
    const selected = before.entries.find(
      (entry) =>
        entry.document.kind === 'primer' &&
        entry.path.endsWith('.primer.json') &&
        !boundIds.has(entry.resourceId)
    );
    if (!selected)
      throw new Error('The saved scientific project has no unbound native primer to edit.');
    const artifactPath = join(workspace.dir, selected.path);
    const original = readFileSync(artifactPath, 'utf8');
    const originalArtifact = parsePrimerArtifact(original);
    const read = (revisionId?: typeof selected.revisionId) =>
      page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          resourceId: selected.resourceId,
          ...(revisionId ? { revisionId } : {}),
        },
      });
    expect((await read(selected.revisionId))?.representation?.text).toBe(original);
    const rowAt = (path: string) =>
      page.locator(
        `[data-testid="file-tree-item"][data-entry-path="${path.replaceAll('"', '\\"')}"]`
      );
    let folder = workspace.dir;
    for (const component of relative(workspace.dir, artifactPath).split('/').slice(0, -1)) {
      folder = join(folder, component);
      const row = rowAt(folder);
      await expect(row).toBeVisible();
      if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
    }
    await rowAt(artifactPath).dblclick();
    const nameEditor = await openPrimerNameEditor(page);
    await expect(nameEditor).toHaveValue(originalArtifact.name);
    const name = `${originalArtifact.name} — ordinary Save measurement`;
    await nameEditor.fill(name);
    const started = performance.now();
    await page.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect
      .poll(
        () =>
          page.evaluate(
            (name) =>
              window
                .__test!.getCanvasState()
                .panels.flatMap((panel) => panel.tabs)
                .some((tab) => tab.type === 'primer' && tab.label === name && !tab.isDirty),
            name
          ),
        { timeout: 60_000 }
      )
      .toBe(true);
    await expect
      .poll(() => parsePrimerArtifact(readFileSync(artifactPath, 'utf8')).name)
      .toBe(name);
    const saveMilliseconds = performance.now() - started;
    const current = await list();
    const saved = current.entries.find((entry) => entry.resourceId === selected.resourceId)!;
    expect(current.head).not.toBe(before.head);
    expect(saved.revisionId).not.toBe(selected.revisionId);
    expect(current.entries.filter((entry) => entry.resourceId !== selected.resourceId)).toEqual(
      before.entries.filter((entry) => entry.resourceId !== selected.resourceId)
    );
    const accepted = await read();
    expect(accepted?.representation?.text).toBe(readFileSync(artifactPath, 'utf8'));
    expect((await read(selected.revisionId))?.representation?.text).toBe(original);
    const updatedArtifact = parsePrimerArtifact(accepted!.representation!.text);
    expect(updatedArtifact).toMatchObject({
      name,
      sequence: originalArtifact.sequence,
      computed: originalArtifact.computed,
    });
    expect(updatedArtifact.oligo).toEqual(originalArtifact.oligo);
    expect(errors).toEqual([]);
    const captureRoot = process.env.DNAFORGE_SCIENTIFIC_SAVE_CAPTURE;
    const capture = captureRoot
      ? JSON.parse(readFileSync(join(captureRoot, 'manifest.json'), 'utf8'))
      : null;
    await testInfo.attach(
      'ordinary-save-receipt',
      jsonAttachment(
        {
          input: captureRoot ?? 'maintained-small-workspace',
          capturedDatabase: capture?.nativeDatabase ?? null,
          acceptedEntryCount: before.entries.length,
          resourceId: selected.resourceId,
          nativePath: selected.path,
          beforeHead: before.head,
          afterHead: current.head,
          beforeRevision: selected.revisionId,
          afterRevision: saved.revisionId,
          saveMilliseconds,
          acceptedNativeAgreement: true,
          unchangedOtherRecords: true,
          historicalBytesPreserved: true,
        },
        2
      )
    );
  }
);
