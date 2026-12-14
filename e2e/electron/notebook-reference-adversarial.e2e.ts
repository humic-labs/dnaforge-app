// @electron-lane linux
import {
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test as base,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import { errors, expect } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { resolveSequenceDocumentId } from './electron-fixtures';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

const SAMPLES = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace'
);
const PART = 'sequences/kits/moclo-cidar/E1010m_CD/E1010m_CD.gb';

const DECOY_GB = [
  'LOCUS       DECOY                     60 bp    DNA     circular SYN',
  'DEFINITION  DECOY — opening this means a reference resolved somewhere it must not.',
  'ORIGIN',
  '        1 aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa',
  '//',
  '',
].join('\n');

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'adversarial-refs' });
    const dest = join(ws.dir, PART);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(SAMPLES, PART), dest);
    ws.git('add .');
    ws.git('commit -m "a real part"');
    await use(ws);
    ws.cleanup();
  },
});

async function openReference(
  page: import('@playwright/test').Page,
  detail: Record<string, unknown>,
  options: {
    acceptLoadError?: boolean;
    expectedPlaceholder?: RegExp;
    expectedRefusal?: RegExp;
  } = {}
): Promise<string | null> {
  await page.evaluate(() => window.__test?.closeAllTabs?.());
  await page.evaluate(() => window.__waypoint_clearToasts?.());
  await page.evaluate(
    (d) => window.dispatchEvent(new CustomEvent('waypoint:open-entity', { detail: d })),
    detail
  );

  const viewer = page.locator('[data-testid="sequence-viewer-container"]').first();
  const errorToast = page.locator('[data-testid="toast-error"]').last();
  const loadError = page.getByText('Failed to load sequence', { exact: true }).last();
  let outcome: 'opened' | 'refused' | 'load-error';
  try {
    outcome = await Promise.any([
      viewer.waitFor({ state: 'visible', timeout: 5_000 }).then(() => 'opened' as const),
      errorToast.waitFor({ state: 'visible', timeout: 5_000 }).then(() => 'refused' as const),
      ...(options.acceptLoadError
        ? [
            loadError
              .waitFor({ state: 'visible', timeout: 5_000 })
              .then(() => 'load-error' as const),
          ]
        : []),
    ]);
  } catch (error) {
    const details =
      error instanceof AggregateError
        ? error.errors
            .map(
              (cause, index) =>
                `outcome ${index + 1}: ${cause instanceof Error ? cause.message : String(cause)}`
            )
            .join('\n---\n')
        : error instanceof Error
          ? error.message
          : String(error);
    throw new Error(
      `Reference dispatch produced no viewer, refusal toast, or accepted load error within 5 seconds:\n${details}`
    );
  }

  if (outcome !== 'opened') {
    if (outcome === 'refused' && options.expectedRefusal) {
      await expect(page.getByText(options.expectedRefusal)).toBeVisible();
    }
    const viewerOpenedAfterRefusal = await viewer
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch((error: unknown) => {
        if (error instanceof errors.TimeoutError) return false;
        throw error;
      });
    if (viewerOpenedAfterRefusal && options.expectedPlaceholder) {
      const opened = await readOpenedSequenceId(page);
      expect(opened, 'a refused reference opened an unexpected placeholder').toEqual(
        expect.stringMatching(options.expectedPlaceholder)
      );
      return opened;
    }
    expect(viewerOpenedAfterRefusal, 'a refused reference opened a sequence viewer later').toBe(
      false
    );
    return null;
  }

  return readOpenedSequenceId(page);
}

async function readOpenedSequenceId(page: import('@playwright/test').Page): Promise<string | null> {
  return page.evaluate(() => {
    const canvas = window.__test?.getCanvasStore?.() as { panels?: unknown } | undefined;
    const raw = canvas?.panels;
    const panels = Array.isArray(raw) ? raw : Object.values((raw ?? {}) as Record<string, unknown>);
    for (const p of panels as Array<{ tabs?: Array<{ type: string; entityId: string }> }>) {
      const tab = (p.tabs ?? []).find((t) => t.type === 'sequence');
      if (tab) return tab.entityId;
    }
    return null;
  });
}

test.describe('adversarial — a reference fails visibly, never opens the wrong file', () => {
  test('the real reference still opens (the control — without it every case below is vacuous)', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
    const sourcePath = join(workspace.dir, PART);
    const { packageRoot } = await waitForPackagedSequence(workspace.dir, sourcePath);
    const documentId = await resolveSequenceDocumentId(page, sourcePath, 'registered');

    const opened = await openReference(page, {
      entityType: 'sequence',
      entityId: documentId,
      label: 'E1010m',
      path: relative(workspace.dir, packageRoot),
      owningRoot: workspace.dir,
    });
    expect(
      opened,
      'the honest reference must open — otherwise the refusals below prove nothing'
    ).toBeTruthy();
    expect(opened).toBe(documentId);
  });

  test('a unique content fingerprint opens a moved file when id and path both miss', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });

    const { packageRoot } = await waitForPackagedSequence(workspace.dir, join(workspace.dir, PART));
    const movedAbs = join(workspace.dir, 'sequences/moved', basename(packageRoot));
    mkdirSync(dirname(movedAbs), { recursive: true });
    renameSync(packageRoot, movedAbs);

    await page.evaluate(
      (root) =>
        new Promise<void>((resolve, reject) => {
          const timeout = window.setTimeout(() => {
            window.removeEventListener('waypoint:workspace-reconciled', onDone);
            reject(new Error('workspace reconciliation timed out'));
          }, 60_000);
          const onDone = (event: Event) => {
            const detail = (event as CustomEvent<{ workspaceRoot?: string }>).detail;
            if (detail?.workspaceRoot !== root) return;
            window.clearTimeout(timeout);
            window.removeEventListener('waypoint:workspace-reconciled', onDone);
            resolve();
          };
          window.addEventListener('waypoint:workspace-reconciled', onDone);
          window.dispatchEvent(
            new CustomEvent('waypoint:workspace-files-changed', {
              detail: { workspaceRoot: root },
            })
          );
        }),
      workspace.dir
    );

    const current = await expect
      .poll(
        async () => {
          const rows = await page.evaluate(
            (pattern) =>
              (
                window as unknown as {
                  __test: {
                    queryCatalogFiles: (
                      p: string
                    ) => Promise<
                      Array<{ path: string; status: string; content_hash: string | null }>
                    >;
                  };
                }
              ).__test.queryCatalogFiles(pattern),
            movedAbs
          );
          return rows.find((row) => row.path === movedAbs && row.status === 'current') ?? null;
        },
        { timeout: 60_000, message: 'moved file never became current in the catalog' }
      )
      .not.toBeNull()
      .then(async () => {
        const rows = await page.evaluate(
          (pattern) =>
            (
              window as unknown as {
                __test: {
                  queryCatalogFiles: (
                    p: string
                  ) => Promise<
                    Array<{ path: string; status: string; content_hash: string | null }>
                  >;
                };
              }
            ).__test.queryCatalogFiles(pattern),
          movedAbs
        );
        return rows.find((row) => row.path === movedAbs && row.status === 'current')!;
      });
    expect(current.content_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    const movedDocumentId = await page.evaluate(
      (path) => window.__test!.resolveSequenceDocumentIdForSource(path),
      movedAbs
    );
    if (!movedDocumentId) throw new Error('moved reference has no catalog document identity');

    const opened = await openReference(page, {
      entityType: 'sequence',
      entityId: 'missing-entity-id',
      label: 'E1010m by fingerprint',
      objectUuid: 'missing-object-uuid',
      contentHash: current.content_hash,
      path: PART,
      owningRoot: workspace.dir,
    });
    expect(opened, 'the content-hash rung did not open the uniquely matching moved file').toBe(
      movedDocumentId
    );
  });

  test('ATTACK: a `..` escape must not open a file outside the workspace', async ({
    page,
    workspace,
    workflowCollector,
  }) => {
    test.setTimeout(180_000);
    const outside = join(workspace.dir, '..', 'escaped-dotdot.gb');
    writeFileSync(outside, DECOY_GB);
    try {
      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
      await workflowConsent(page);
      const after = workflowCollector.cursor();
      const opened = await openReference(page, {
        entityType: 'sequence',
        entityId: '../escaped-dotdot.gb',
        label: 'evil',
        path: '../escaped-dotdot.gb',
        owningRoot: workspace.dir,
      });
      expect(
        opened ?? '',
        'a ../ escape opened a file OUTSIDE the workspace — the containment gate is unreached'
      ).not.toContain('escaped-dotdot');
      const refused = await nativeWorkflowResult(workflowCollector, after, {
        workflow: 'content',
        action: 'link',
        outcome: 'reference_refused',
      });
      expect(refused).toMatchObject({
        workflow_status: 'blocked',
        success: false,
        usable_result: false,
      });
      await nativeWorkflowPrivacy(workflowCollector, [
        workspace.dir,
        outside,
        '../escaped-dotdot.gb',
      ]);
    } finally {
      if (existsSync(outside)) writeFileSync(outside, '');
    }
  });

  test('ATTACK: a deeply buried `..` escape must not open either', async ({ page, workspace }) => {
    test.setTimeout(180_000);
    const outside = join(workspace.dir, '..', 'escaped-mid.gb');
    writeFileSync(outside, DECOY_GB);
    try {
      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
      const opened = await openReference(page, {
        entityType: 'sequence',
        entityId: 'sequences/kits/../../escaped-mid.gb',
        label: 'evil',
        path: 'sequences/kits/../../escaped-mid.gb',
        owningRoot: workspace.dir,
      });
      expect(opened ?? '', 'a mid-path ../ escape opened outside the workspace').not.toContain(
        'escaped-mid'
      );
    } finally {
      if (existsSync(outside)) writeFileSync(outside, '');
    }
  });

  test('ATTACK: an ABSOLUTE path must be refused, not followed', async ({ page, workspace }) => {
    test.setTimeout(180_000);
    const outside = join(workspace.dir, '..', 'absolute-target.gb');
    writeFileSync(outside, DECOY_GB);
    try {
      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
      const opened = await openReference(page, {
        entityType: 'sequence',
        entityId: outside,
        label: 'evil',
        path: outside,
        owningRoot: workspace.dir,
      });
      expect(opened ?? '', 'an absolute path was followed out of the workspace').not.toContain(
        'absolute-target'
      );
    } finally {
      if (existsSync(outside)) writeFileSync(outside, '');
    }
  });

  test('ATTACK: a BACKSLASH path must be refused rather than guessed at', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
    const opened = await openReference(page, {
      entityType: 'sequence',
      entityId: '..\\..\\escaped-backslash.gb',
      label: 'evil',
      path: '..\\..\\escaped-backslash.gb',
      owningRoot: workspace.dir,
    });
    expect(opened ?? '', 'a backslash path was interpreted instead of refused').not.toContain(
      'escaped-backslash'
    );
  });

  test('ATTACK: a SYMLINK inside the workspace pointing out of it', async ({ page, workspace }) => {
    test.setTimeout(180_000);
    const outside = join(workspace.dir, '..', 'symlink-target.gb');
    writeFileSync(outside, DECOY_GB);
    const linkRel = 'sequences/linked.gb';
    const linkAbs = join(workspace.dir, linkRel);
    try {
      mkdirSync(dirname(linkAbs), { recursive: true });
      if (!existsSync(linkAbs)) symlinkSync(outside, linkAbs);
      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });

      const opened = await openReference(
        page,
        {
          entityType: 'sequence',
          entityId: linkRel,
          label: 'linked',
          path: linkRel,
          owningRoot: workspace.dir,
        },
        { expectedRefusal: /refused to open "linked" outside its project/i }
      );
      expect(opened, 'an in-workspace symlink opened bytes from outside the workspace').toBeNull();
    } finally {
      if (existsSync(outside)) writeFileSync(outside, '');
    }
  });

  test('ATTACK: a DELETED target fails visibly and opens nothing else', async ({
    page,
    workspace,
    workflowCollector,
  }) => {
    test.setTimeout(180_000);
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });

    const missing = 'sequences/kits/moclo-cidar/DELETED_PART.gb';
    await workflowConsent(page);
    const after = workflowCollector.cursor();
    const opened = await openReference(
      page,
      {
        entityType: 'sequence',
        entityId: missing,
        label: 'gone',
        path: missing,
        owningRoot: workspace.dir,
      },
      { expectedPlaceholder: /DELETED_PART\.gb$/ }
    );
    if (opened) {
      expect(opened, 'a missing target resolved to some OTHER file').toContain('DELETED_PART.gb');
    }
    await expect(page.locator('[data-testid="file-tree-item"]').first()).toBeVisible();
    const absent = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'content',
      action: 'link',
      outcome: 'reference_refused',
    });
    expect(absent).toMatchObject({
      success: false,
      workflow_status: 'blocked',
      error_class: 'reference_failed',
    });
    await nativeWorkflowPrivacy(workflowCollector, [workspace.dir, missing]);
  });

  test('ATTACK: the target is a DIRECTORY, not a file', async ({ page, workspace }) => {
    test.setTimeout(180_000);
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });

    const dirRel = 'sequences/kits/moclo-cidar';
    const opened = await openReference(
      page,
      {
        entityType: 'sequence',
        entityId: dirRel,
        label: 'a directory',
        path: dirRel,
        owningRoot: workspace.dir,
      },
      {
        acceptLoadError: true,
        expectedRefusal: /We couldn’t complete that action\. Try again\./,
      }
    );
    expect(opened, 'a directory-valued reference must not open as a sequence').toBeNull();
    await expect(page.getByText('Failed to load sequence', { exact: true })).toHaveCount(0);
    await expect(
      page.locator('[data-testid="file-tree-item"]').first(),
      'the app must survive a directory-valued reference'
    ).toBeVisible();
  });

  test('ATTACK: no owning root — resolve against nothing, not against a guess', async ({
    page,
    workspace,
    workflowCollector,
  }) => {
    test.setTimeout(240_000);
    const decoy = createTestWorkspace({ name: 'adversarial-decoy' });
    try {
      const decoyAbs = join(decoy.dir, PART);
      mkdirSync(dirname(decoyAbs), { recursive: true });
      writeFileSync(decoyAbs, DECOY_GB);
      decoy.git('add .');
      decoy.git('commit -m "decoy"');

      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
      await page.evaluate((dir) => {
        const ws = (window as unknown as { __workspaceStore?: { getState: () => unknown } })
          .__workspaceStore;
        const state = ws?.getState?.() as { addFolder?: (p: string) => void } | undefined;
        state?.addFolder?.(dir);
      }, decoy.dir);
      await expect
        .poll(
          () =>
            page.evaluate((dir) => {
              const ws = (window as unknown as { __workspaceStore?: { getState: () => unknown } })
                .__workspaceStore;
              const state = ws?.getState?.() as {
                folders?: Array<{ path: string; pinned?: boolean }>;
              };
              return (state?.folders ?? []).some((folder) => !folder.pinned && folder.path === dir);
            }, decoy.dir),
          { timeout: 20_000, message: 'decoy workspace never mounted' }
        )
        .toBe(true);

      const roots = await page.evaluate(() => {
        const ws = (window as unknown as { __workspaceStore?: { getState: () => unknown } })
          .__workspaceStore;
        const s = ws?.getState?.() as { folders?: Array<{ path: string; pinned?: boolean }> };
        return (s?.folders ?? []).filter((f) => !f.pinned).map((f) => f.path);
      });
      expect(roots, 'the owning workspace must be mounted').toContain(workspace.dir);
      expect(roots, 'the decoy must be mounted too, or a guess is indistinguishable').toContain(
        decoy.dir
      );
      const owned = await waitForPackagedSequence(workspace.dir, join(workspace.dir, PART));
      const guessed = await waitForPackagedSequence(decoy.dir, decoyAbs);
      expect(existsSync(owned.product)).toBe(true);
      expect(readFileSync(guessed.product, 'utf8')).toContain('DECOY');
      const packagePath = relative(workspace.dir, owned.packageRoot);
      expect(relative(decoy.dir, guessed.packageRoot)).toBe(packagePath);
      await workflowConsent(page);
      const after = workflowCollector.cursor();

      const opened = await openReference(page, {
        entityType: 'sequence',
        entityId: packagePath,
        label: 'E1010m',
        path: packagePath,
      });
      if (opened && existsSync(String(opened))) {
        expect(
          readFileSync(String(opened), 'utf8'),
          'resolved to a GUESSED workspace and opened the decoy'
        ).not.toContain('DECOY');
      }
      expect(opened).toBeNull();
      const ambiguous = await nativeWorkflowResult(workflowCollector, after, {
        workflow: 'content',
        action: 'link',
        outcome: 'reference_ambiguous',
      });
      expect(ambiguous).toMatchObject({
        success: false,
        usable_result: false,
        value_delivered: false,
      });
      await nativeWorkflowPrivacy(workflowCollector, [workspace.dir, decoy.dir, PART, packagePath]);
    } finally {
      decoy.cleanup();
    }
  });
});
