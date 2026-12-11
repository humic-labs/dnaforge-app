// @electron-lane linux
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { deleteLimsEntityProjection } from './helpers/lims-audit-oracle';
import {
  deletePrimerProjectionRows,
  seedLegacyMg1655PrimerBindings,
} from './helpers/search-native-fixture-oracles';
import { fixturePath } from './fixtures/git-workspace';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import {
  scrollWrapToPosition,
  wrapNucleotidePoint,
  wrapNucleotidePoints,
} from '../helpers/wrap-viewer';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };

async function currentSelection(page: Page): Promise<RangeSelection | null> {
  return page.evaluate(() => {
    const selections = (window as unknown as DesktopTestWindow).__test?.workspaceSelection ?? {};
    const path = Object.keys(selections)[0];
    return path ? (selections[path]?.selection ?? null) : null;
  });
}

async function dragSelectVisibleCanvasRange(
  page: Page
): Promise<{ point: { x: number; y: number }; selection: RangeSelection }> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await scrollWrapToPosition(page, 1020);
  const [from, to] = await wrapNucleotidePoints(page, [1000, 1040]);
  await canvas.dragTo(canvas, { sourcePosition: from, targetPosition: to });
  await expect
    .poll(() => currentSelection(page))
    .toMatchObject({ kind: 'range', start: 999, end: 1039 });
  const selection = await currentSelection(page);
  if (!selection || selection.kind !== 'range') throw new Error('Missing primer range selection');
  return { point: await wrapNucleotidePoint(page, 1020), selection };
}

async function contextMenuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
      const style = getComputedStyle(element);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((menu) =>
      Array.from(menu.querySelectorAll('button')).map((button) => button.textContent?.trim() ?? '')
    );
  });
}

async function clickCreateForwardPrimer(page: Page): Promise<void> {
  await page.getByRole('menuitem', { name: 'Create Forward Primer →', exact: true }).click();
}

async function ensureAnalysisEngineReady(
  electronApp: ElectronApplication,
  page: Page
): Promise<void> {
  electronApp.on('console', (message) => {
    if (message.text().includes('[Sidecar')) {
      console.log(`[electron-main] ${message.text()}`);
    }
  });
  let restartRequested = false;
  await expect
    .poll(
      async () => {
        const status = await page.evaluate(() =>
          (window as unknown as DesktopTestWindow).electronAPI!.config.getSidecarStatus()
        );
        if (!restartRequested && ['error', 'timeout', 'stopped'].includes(status)) {
          restartRequested = true;
          const restart = page.getByRole('button', { name: 'Restart' });
          if (await restart.isVisible().catch(() => false)) await restart.click();
        }
        return status;
      },
      { timeout: 60_000, intervals: [500, 1000, 2000] }
    )
    .toBe('ready');
}

test.describe('primer file authority', () => {
  test('ordinary complete MG1655 keeps attached primers non-editable and within its frame budget', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const genomePath = join(workspace.dir, 'ecoli-mg1655-complete.gb');
    copyFileSync(fixturePath('mg1655Complete'), genomePath);
    workspace.git('add ecoli-mg1655-complete.gb');
    workspace.git('commit -m "e2e: add complete MG1655 primer stress fixture"');
    const { product: packagedGenomePath } = await waitForPackagedSequence(
      workspace.dir,
      genomePath,
      120_000
    );

    await page.waitForFunction(() => !!window.__test?.openSequenceTab, null, { timeout: 30_000 });
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await page.evaluate((path) => window.__test!.openSequenceTab(path), packagedGenomePath);
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 60_000 });
    await page.waitForFunction(
      () => {
        const documentId = window.__test?.getLoadedSequences().activeDocumentId;
        const debug = (
          window as unknown as {
            __sequencePrimerDebug?: Record<string, { primerSequenceId?: number | null }>;
          }
        ).__sequencePrimerDebug;
        return documentId ? typeof debug?.[documentId]?.primerSequenceId === 'number' : false;
      },
      null,
      { timeout: 30_000 }
    );

    const primerCount = 120;
    const sequenceId = await page.evaluate(() => {
      const documentId = window.__test!.getLoadedSequences().activeDocumentId!;
      const debug = (
        window as unknown as {
          __sequencePrimerDebug: Record<string, { primerSequenceId: number }>;
        }
      ).__sequencePrimerDebug[documentId];
      return debug.primerSequenceId;
    });
    await seedLegacyMg1655PrimerBindings(
      electronApp,
      workspace.dir,
      sequenceId,
      packagedGenomePath
    );
    await page.evaluate(() => {
      const canvas = window.__test!.getCanvasStore();
      const panelId = canvas.focusedPanelId;
      if (!panelId) throw new Error('Complete MG1655 has no active tab to reload');
      const panel = canvas.panels[panelId];
      if (!panel?.activeTabId) throw new Error('Complete MG1655 has no active tab to reload');
      canvas.closeTab(panel.id, panel.activeTabId);
    });

    await page.evaluate((path) => window.__test!.openSequenceTab(path), packagedGenomePath);
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 60_000 });
    await page.waitForFunction(
      () => (window as unknown as { __webglReady?: boolean }).__webglReady,
      null,
      {
        timeout: 90_000,
      }
    );

    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const documentId = window.__test!.getLoadedSequences().activeDocumentId!;
            const primerDebug = (
              window as unknown as {
                __sequencePrimerDebug: Record<string, { primerRecordCount: number }>;
              }
            ).__sequencePrimerDebug[documentId];
            const renderer = (
              window as unknown as {
                __webglRenderer?: {
                  getPrimerDebugSnapshot?: () => {
                    loadedPrimers?: number;
                    pbsHandles?: number;
                  };
                };
              }
            ).__webglRenderer;
            const snapshot = renderer?.getPrimerDebugSnapshot?.();
            return {
              records: primerDebug?.primerRecordCount ?? -1,
              loaded: snapshot?.loadedPrimers ?? -1,
              handles: snapshot?.pbsHandles ?? -1,
            };
          }),
        { timeout: 30_000 }
      )
      .toEqual({ records: primerCount, loaded: primerCount, handles: 0 });

    const frameStats = await page.evaluate(async () => {
      const runtime = window as unknown as {
        __webglFrameProbeEnabled?: boolean;
        __webglFrameProbeMax?: number;
        __webglFrameProbeClear?: () => void;
        __webglFrameProbeEntries?: () => Array<{
          zoom: number;
          viewOffset: number;
          visibleWorkBudgetViolations: string[];
        }>;
        __webglSetZoom?: (zoom: number) => void;
        __webglSetViewOffset?: (viewOffset: number) => void;
        __webglRequestRender?: () => void;
        __webglState?: { viewOffset: number };
      };
      runtime.__webglFrameProbeEnabled = true;
      runtime.__webglFrameProbeMax = 2_000;
      runtime.__webglFrameProbeClear?.();
      runtime.__webglSetZoom?.(1);
      const settleDeadline = performance.now() + 15_000;
      let observedRequestedZoom = false;
      let lastSampleCount = 0;
      let quietSince = performance.now();
      while (performance.now() < settleDeadline) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const samples = runtime.__webglFrameProbeEntries?.() ?? [];
        if (samples.length !== lastSampleCount) {
          lastSampleCount = samples.length;
          quietSince = performance.now();
        }
        const latest = samples.at(-1);
        observedRequestedZoom = latest?.zoom === 1;
        if (observedRequestedZoom && performance.now() - quietSince >= 500) break;
      }
      if (!observedRequestedZoom) {
        throw new Error('MG1655 WebGL map did not settle at the requested initial zoom');
      }
      runtime.__webglFrameProbeClear?.();
      const canvas = document.querySelector(
        '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
      );
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing MG1655 WebGL map');
      const setViewOffset = runtime.__webglSetViewOffset;
      if (!setViewOffset) throw new Error('MG1655 WebGL map has no view offset control');
      const startOffset = runtime.__webglState?.viewOffset ?? 0;
      for (let index = 0; index < 30; index += 1) {
        setViewOffset(startOffset + (index + 1) * 0.06);
        runtime.__webglRequestRender?.();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      const samples = runtime.__webglFrameProbeEntries?.() ?? [];
      const violations = Array.from(
        new Set(samples.flatMap((sample) => sample.visibleWorkBudgetViolations ?? []))
      );
      const moved = new Set(samples.map((sample) => sample.viewOffset.toFixed(6))).size > 1;
      return { samples: samples.length, violations, moved };
    });
    expect(frameStats.samples).toBeGreaterThan(10);
    expect(frameStats.moved).toBe(true);
    expect(frameStats.violations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('reviewed DevPanel projects preserve auxiliary inputs, clean baselines and reference access', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset ===
        'function'
    );

    await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
        'agent-trace-cli'
      );
    });
    const cliRoot = await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__workspaceStore
          .getState()
          .folders.find((folder: { name: string }) => folder.name === 'agent-trace-cli')
          ?.path as string
    );
    expect(cliRoot).toContain('/managed-workspaces/');
    const cliFiles = ['input/vector.fa', 'input/insert.fa', 'input/mutation_case.fa'];
    const before = cliFiles.map((file) => readFileSync(join(cliRoot, file), 'utf8'));
    expect(before[0]).toContain('>agent_trace_vector_synthetic');
    expect(before[1]).toContain('>stress_response_insert_synthetic');
    expect(before[2].match(/^>/gm)).toHaveLength(2);
    const manifest = JSON.parse(readFileSync(join(cliRoot, '.forge/catalog.json'), 'utf8'));
    expect(manifest.entities).toEqual(
      expect.arrayContaining(
        cliFiles.map((file) =>
          expect.objectContaining({
            type: 'file',
            placement: expect.objectContaining({ kind: 'file', relativePath: file }),
          })
        )
      )
    );
    const cliRows = await page.evaluate(
      async (root) =>
        window.electronAPI.db.select(
          'SELECT id FROM workspaces WHERE path = ? AND repo_uuid IS NOT NULL AND access_mode = ?',
          [root, 'writable']
        ),
      cliRoot
    );
    expect(cliRows).toHaveLength(1);
    expect(cliFiles.map((file) => readFileSync(join(cliRoot, file), 'utf8'))).toEqual(before);
    await expect
      .poll(() => existsSync(join(cliRoot, 'prompts', '.forge', 'notebook.json')), {
        timeout: 20_000,
      })
      .toBe(true);
    await page.evaluate((workspaceRoot) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot } })
      );
    }, cliRoot);
    await expect
      .poll(
        () =>
          execFileSync('git', ['status', '--porcelain'], { cwd: cliRoot, encoding: 'utf8' }).trim(),
        { timeout: 30_000 }
      )
      .toBe('');

    await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
        'real-assembly-gibson-pcr-pcr-spacer-finalization'
      );
    });
    const assemblyRoot = await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__workspaceStore
          .getState()
          .folders.find((folder: { name: string }) => folder.name === 'real-fixtures')
          ?.path as string
    );
    expect(existsSync(join(assemblyRoot, 'pUC19/pUC19.gb'))).toBe(true);
    expect(
      execFileSync('git', ['status', '--porcelain'], { cwd: assemblyRoot, encoding: 'utf8' }).trim()
    ).toBe('');

    await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
        'recently-edited-reference-boundary'
      );
    });
    const roots = await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__workspaceStore
        .getState()
        .folders.map((folder: { name: string; path: string; pinned?: boolean }) => ({
          name: folder.name,
          path: folder.path,
          pinned: folder.pinned,
        }))
    );
    const reference = roots.find((folder: { name: string }) => folder.name === 'test-fixtures');
    expect(reference?.pinned).toBe(true);
    const access = await page.evaluate(
      async (root) =>
        window.electronAPI.db.select('SELECT access_mode FROM workspaces WHERE path = ?', [root]),
      reference!.path
    );
    expect(access).toEqual([expect.objectContaining({ access_mode: 'reference' })]);
    expect(pageErrors).toEqual([]);
  });

  test('DevPanel preserves clone inputs through real alignment and attachment', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset ===
        'function'
    );
    await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
        'sequence-package-attach-two-clones'
      );
    });
    const attachRoot = await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__workspaceStore
          .getState()
          .folders.find((folder: { name: string }) => folder.name === 'sequence-package-attach')
          ?.path as string
    );
    expect(
      readFileSync(join(attachRoot, 'sequences/pUC19/contents/clone-1.fasta'), 'utf8')
    ).toContain('>clone-1');
    expect(
      readFileSync(join(attachRoot, 'sequences/pUC19/contents/clone-1-2.fasta'), 'utf8')
    ).toContain('>clone-1-collision');
    expect(readFileSync(join(attachRoot, 'drop-inbox/clone-a/clone-1.fasta'), 'utf8')).toContain(
      '>clone-1\n'
    );
    expect(readFileSync(join(attachRoot, 'drop-inbox/clone-b/clone-1.fasta'), 'utf8')).toContain(
      '>clone-1-collision\n'
    );
    expect(existsSync(join(attachRoot, 'sequences/pUC19/.forge/plasmid.json'))).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test('DevPanel creates a regular project that completes the real primer save', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setViewportSize({ width: 1024, height: 768 });

    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset ===
        'function',
      undefined,
      { timeout: 15_000 }
    );
    const workspaceRoot = await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
        'primer-file-authority'
      );
      return (window as unknown as DesktopTestWindow).__workspaceStore
        .getState()
        .folders.find((folder: { name: string }) => folder.name === 'Primer development')?.path as
        | string
        | undefined;
    });
    if (!workspaceRoot) throw new Error('Primer proof scenario did not mount a workspace');
    expect(workspaceRoot).toContain('/managed-workspaces/');
    expect(workspaceRoot).not.toContain('/dev-scenarios/');
    const project = await page.evaluate(async (root) => {
      const rows = await window.electronAPI.db.select(
        'SELECT name FROM workspaces WHERE path = ? AND repo_uuid IS NOT NULL AND archived_at IS NULL AND trashed_at IS NULL',
        [root]
      );
      return rows;
    }, workspaceRoot);
    expect(project).toEqual([expect.objectContaining({ name: 'Primer development' })]);
    expect(existsSync(join(workspaceRoot, '.git'))).toBe(true);

    const sourcePath = join(workspaceRoot, 'pUC19', 'pUC19.gb');
    const guidePath = join(workspaceRoot, 'PROOF', 'PROOF.md');
    const primerPath = join(workspaceRoot, 'pUC19_devpanel_F1.primer.json');
    const sourceBefore = readFileSync(sourcePath, 'utf8');
    expect(readFileSync(guidePath, 'utf8')).toContain('## What success looks like');
    expect(
      execFileSync('git', ['log', '--format=%s'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
      }).trim()
    ).toContain('Initialize primer file authority proof workspace');

    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(
        () =>
          page.evaluate(async (path) => {
            const rows = await (window as unknown as DesktopTestWindow).electronAPI!.db.select(
              `SELECT s.id FROM sequences s
               JOIN indexed_files f ON f.id = s.file_id
               WHERE f.path = ?`,
              [path]
            );
            return rows.length;
          }, sourcePath),
        { timeout: 15_000 }
      )
      .toBe(1);

    await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await expect(canvas).toBeVisible({ timeout: 15_000 });
    const { point } = await dragSelectVisibleCanvasRange(page);
    await canvas.click({ button: 'right', position: point, force: true });
    await expect
      .poll(() => contextMenuLabels(page), { timeout: 5_000 })
      .toEqual(expect.arrayContaining(['Create Forward Primer →']));
    await clickCreateForwardPrimer(page);

    await expect(page.getByTestId('primer-creation-form')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('primer-name-input').fill('pUC19_devpanel_F1');
    const initialPosition = Number(await page.getByTestId('primer-position-input').inputValue());
    const oligoBefore = await page
      .getByTestId('primer-sequence-input')
      .getAttribute('data-oligo-notation');
    await page.getByRole('button', { name: 'Increase binding position', exact: true }).click();
    await expect(page.getByTestId('primer-position-input')).toHaveValue(
      String(initialPosition + 1)
    );
    await expect(page.getByTestId('primer-sequence-input')).toHaveAttribute(
      'data-oligo-notation',
      oligoBefore!
    );
    const previewHeight = await page
      .getByTestId('primer-preview-box')
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(previewHeight).toBe(72);
    await expect(page.getByRole('combobox', { name: 'Schema' })).toHaveAttribute(
      'aria-required',
      'true'
    );
    await expect(page.getByRole('button', { name: 'Save Primer' })).toBeEnabled();

    await expect(page.getByTestId('primer-save-location-picker')).toBeVisible();
    await page.getByRole('button', { name: 'Save Primer' }).click();
    await expect(page.getByTestId('primer-creation-form')).toBeHidden({ timeout: 20_000 });

    await expect.poll(() => existsSync(primerPath), { timeout: 10_000 }).toBe(true);
    const artifact = JSON.parse(readFileSync(primerPath, 'utf8')) as {
      id: string;
      registry: { entityId: string };
      bindings: Array<{ coordinates: { start: number; end: number; strand: number } }>;
    };
    expect(artifact.registry.entityId).toBe(artifact.id);
    expect(artifact.bindings).toHaveLength(1);
    expect(artifact.bindings[0].coordinates).toMatchObject({
      end: initialPosition + 1,
      start: initialPosition + 1 - oligoBefore!.length,
      strand: 1,
    });
    expect(readFileSync(sourcePath, 'utf8')).toBe(sourceBefore);

    const projections = await page.evaluate(async (entityId) => {
      const api = (window as unknown as DesktopTestWindow).electronAPI!;
      const primer = await api.db.select(`SELECT id FROM primers WHERE id = ?`, [entityId]);
      const entities = await window.electronAPI.lims.queryEntities({ id: entityId });
      const bindings = await api.db.select(`SELECT id FROM primer_bindings WHERE primer_id = ?`, [
        entityId,
      ]);
      return { primers: primer.length, entities: entities.length, bindings: bindings.length };
    }, artifact.id);
    expect(projections).toEqual({ primers: 1, entities: 1, bindings: 1 });
    expect(
      execFileSync('git', ['log', '-1', '--format=%s', '--', 'pUC19_devpanel_F1.primer.json'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
      }).trim()
    ).toBe('Add primer pUC19_devpanel_F1');
    expect(
      execFileSync('git', ['status', '--porcelain'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
      }).trim()
    ).toBe('');

    const nextWorkspaceRoot = await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
        'primer-file-authority'
      );
      return (window as unknown as DesktopTestWindow).__workspaceStore
        .getState()
        .folders.find((folder: { name: string }) => folder.name === 'Primer development')?.path as
        | string
        | undefined;
    });
    expect(nextWorkspaceRoot).toBeTruthy();
    expect(pageErrors).toEqual([]);
    expect(nextWorkspaceRoot).not.toBe(workspaceRoot);
    expect(existsSync(join(nextWorkspaceRoot!, 'pUC19_devpanel_F1.primer.json'))).toBe(false);
  });

  test('@tripwire primer file authority: drag-save, rebuild, detach, and reattach preserve file authority', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const sourceBefore = readFileSync(workspace.gbFile, 'utf8');
    const primerPath = join(workspace.dir, 'pUC19_drag_F1.primer.json');
    const unrelatedPath = join(workspace.dir, 'notes', 'unrelated.txt');
    mkdirSync(join(workspace.dir, 'notes'), { recursive: true });
    writeFileSync(unrelatedPath, 'preexisting staged work\n');
    workspace.git('add notes/unrelated.txt');

    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    const sourceDocumentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    expect(sourceDocumentId).toBeTruthy();
    await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await expect(canvas).toBeVisible({ timeout: 15_000 });
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      { canvasSelector: 'canvas[data-testid="sequence-canvas-main"]' },
      { timeout: 15_000 }
    );

    const { point, selection } = await dragSelectVisibleCanvasRange(page);
    await canvas.click({ button: 'right', position: point, force: true });
    await expect
      .poll(() => contextMenuLabels(page), { timeout: 5_000 })
      .toEqual(expect.arrayContaining(['Create Forward Primer →']));
    await clickCreateForwardPrimer(page);

    await expect(page.getByTestId('primer-creation-form')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('primer-name-input').fill('pUC19_drag_F1');

    await expect(page.getByTestId('primer-save-location-picker')).toBeVisible();
    await page.getByRole('button', { name: 'Save Primer' }).click();
    await expect(page.getByTestId('primer-creation-form')).toBeHidden({ timeout: 20_000 });
    await expect.poll(() => existsSync(primerPath), { timeout: 10_000 }).toBe(true);

    const artifact = JSON.parse(readFileSync(primerPath, 'utf8')) as {
      schema: string;
      id: string;
      name: string;
      sequence: { bases: string; length: number };
      metadata: { source: string };
      registry: { required: boolean; entityId: string; kind: string; use: string };
      file: { workspaceRelativePath: string };
      bindings: Array<{
        id: string;
        relation: string;
        target: {
          documentId: string;
          fileContentHash: string;
          normalizedSequenceHash: string;
          length: number;
          topology: string;
        };
        coordinates: { start: number; end: number; strand: number };
      }>;
    };
    const sourceSequence = parseGenBankFull(sourceBefore).sequence;
    const bindingEnd = selection.end + 1;
    const selectedBases =
      selection.wraps || selection.start > selection.end
        ? sourceSequence.slice(selection.start) + sourceSequence.slice(0, bindingEnd)
        : sourceSequence.slice(selection.start, bindingEnd);

    expect(artifact).toMatchObject({
      schema: 'dnaforge.primer',
      name: 'pUC19_drag_F1',
      metadata: { source: 'drag-selection' },
      registry: { required: true, kind: 'oligo', use: 'primer' },
      file: { workspaceRelativePath: 'pUC19_drag_F1.primer.json' },
      bindings: [
        {
          relation: 'binds_to_sequence',
          target: {
            documentId: sourceDocumentId,
            length: sourceSequence.length,
            topology: 'circular',
          },
          coordinates: {
            start: selection.start,
            end: bindingEnd,
            strand: 1,
          },
        },
      ],
    });
    expect(artifact.registry.entityId).toBe(artifact.id);
    expect(artifact.sequence.bases).toBe(selectedBases);
    expect(artifact.sequence.length).toBe(selectedBases.length);

    const databaseState = await page.evaluate(async (entityId) => {
      const api = (window as unknown as DesktopTestWindow).electronAPI!;
      const entity = (await window.electronAPI.lims.queryEntities({ id: entityId }))[0];
      const history = await window.electronAPI.lims.getEntityHistory({ entityId });
      const audit = history.filter((entry) => entry.eventType === 'entity_registered');
      const projection = (
        await api.db.select(
          `SELECT p.id, p.name, p.sequence, b.sequence_id, b.binding_start,
                  b.binding_end, b.strand
           FROM primers p
           JOIN primer_bindings b ON b.primer_id = p.id
           WHERE p.id = ?`,
          [entityId]
        )
      )[0];
      return { entity, audit, projection };
    }, artifact.id);

    expect(databaseState.entity).toMatchObject({
      id: artifact.id,
      kind: 'oligo',
      name: 'pUC19_drag_F1',
      registrationStatus: 'registered',
    });
    expect(databaseState.entity.fields).toMatchObject({
      use: 'primer',
      artifact: { relativePath: 'pUC19_drag_F1.primer.json' },
      bindings: [expect.objectContaining({ relation: 'binds_to_sequence' })],
    });
    expect(databaseState.audit).toHaveLength(1);
    expect(databaseState.projection).toMatchObject({
      id: artifact.id,
      name: 'pUC19_drag_F1',
      sequence: artifact.sequence.bases,
      sequence_id: expect.any(Number),
      binding_start: selection.start,
      binding_end: bindingEnd,
      strand: 1,
    });
    expect(databaseState.projection.sequence_id).toBeGreaterThan(0);

    expect(await deleteLimsEntityProjection(electronApp, artifact.id)).toBe(1);
    expect(
      await page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), artifact.id)
    ).toHaveLength(0);
    expect(
      await deletePrimerProjectionRows(electronApp, workspace.dir, [artifact.id])
    ).toMatchObject({
      primers: 1,
    });
    await page.evaluate(
      ({ workspaceRoot, artifactPath }) => {
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', {
            detail: { workspaceRoot, path: artifactPath },
          })
        );
      },
      { workspaceRoot: workspace.dir, artifactPath: primerPath }
    );
    await expect
      .poll(
        () =>
          page.evaluate(async (entityId) => {
            const api = (window as unknown as DesktopTestWindow).electronAPI!;
            const primer = await api.db.select(`SELECT id FROM primers WHERE id = ?`, [entityId]);
            const entities = await window.electronAPI.lims.queryEntities({ id: entityId });
            const bindings = await api.db.select(
              `SELECT id FROM primer_bindings WHERE primer_id = ?`,
              [entityId]
            );
            const history = await window.electronAPI.lims.getEntityHistory({ entityId });
            return {
              primer: primer.length,
              entity: entities.length,
              bindings: bindings.length,
              registrations: history.filter((entry) => entry.eventType === 'entity_registered')
                .length,
            };
          }, artifact.id),
        { timeout: 20_000 }
      )
      .toEqual({ primer: 1, entity: 1, bindings: 1, registrations: 1 });

    const bindingId = artifact.bindings[0].id;
    await page.getByTestId(`primer-detach-${bindingId}`).click({ force: true });
    await expect
      .poll(() => JSON.parse(readFileSync(primerPath, 'utf8')), { timeout: 15_000 })
      .toMatchObject({ artifactRevision: 2, bindings: [] });
    const primerBindingProjection = (entityId: string) =>
      page.evaluate(async (id) => {
        const api = (window as unknown as DesktopTestWindow).electronAPI!;
        const bindings = await api.db.select(`SELECT id FROM primer_bindings WHERE primer_id = ?`, [
          id,
        ]);
        const entity = (await window.electronAPI.lims.queryEntities({ id }))[0];
        return { bindingCount: bindings.length, registryBindings: entity?.fields.bindings };
      }, entityId);
    await expect
      .poll(() => primerBindingProjection(artifact.id), { timeout: 15_000 })
      .toEqual({ bindingCount: 0, registryBindings: [] });

    await ensureAnalysisEngineReady(electronApp, page);
    await page.getByTestId('primers-tab-find').click();
    await page.getByTestId('region-mode-select').selectOption('entire');
    const attachButton = page.getByTestId(`search-attach-${artifact.id}`);
    const searchButton = page.getByTestId('primer-search-button');
    await expect
      .poll(
        async () => {
          if (await attachButton.isVisible().catch(() => false)) return true;
          if (await searchButton.isEnabled().catch(() => false)) {
            await searchButton.click().catch(() => undefined);
          }
          return attachButton.isVisible().catch(() => false);
        },
        { timeout: 60_000, intervals: [1000] }
      )
      .toBe(true);
    await attachButton.click();
    await expect
      .poll(() => JSON.parse(readFileSync(primerPath, 'utf8')), { timeout: 15_000 })
      .toMatchObject({
        artifactRevision: 3,
        bindings: [expect.objectContaining({ relation: 'binds_to_sequence' })],
      });
    await expect
      .poll(() => primerBindingProjection(artifact.id), { timeout: 15_000 })
      .toEqual({
        bindingCount: 1,
        registryBindings: [expect.objectContaining({ relation: 'binds_to_sequence' })],
      });
    const reattachedArtifact = JSON.parse(readFileSync(primerPath, 'utf8')) as {
      bindings: Array<{ id: string }>;
    };
    await page.getByTestId('primers-tab-attached').click();
    await expect(page.getByTestId(`primer-row-${reattachedArtifact.bindings[0].id}`)).toContainText(
      'pUC19_drag_F1'
    );

    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sourceBefore);
    await expect
      .poll(() => workspace.git('rev-list --count HEAD -- pUC19_drag_F1.primer.json'), {
        timeout: 15_000,
      })
      .toBe('3');
    expect(workspace.git('log -1 --format=%s -- pUC19_drag_F1.primer.json')).toBe(
      'Update primer pUC19_drag_F1'
    );
    expect(workspace.git('show --name-only --format= HEAD')).not.toContain('notes/unrelated.txt');
    expect(workspace.git('status --porcelain')).toBe('A  notes/unrelated.txt');
  });

  test('canceling the primer form leaves the source, registry, filesystem, and Git untouched', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const sourceBefore = readFileSync(workspace.gbFile, 'utf8');
    const headBefore = workspace.git('rev-parse HEAD');
    const primerPath = join(workspace.dir, 'canceled_F1.primer.json');

    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await expect(canvas).toBeVisible({ timeout: 15_000 });

    const { point } = await dragSelectVisibleCanvasRange(page);
    await canvas.click({ button: 'right', position: point, force: true });
    await expect
      .poll(() => contextMenuLabels(page), { timeout: 5_000 })
      .toEqual(expect.arrayContaining(['Create Forward Primer →']));
    await clickCreateForwardPrimer(page);
    await expect(page.getByTestId('primer-creation-form')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('primer-name-input').fill('canceled_F1');

    await expect(page.getByTestId('primer-save-location-picker')).toBeVisible();
    await page.getByTestId('primer-creation-form').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('primer-creation-form')).toBeHidden();

    expect(existsSync(primerPath)).toBe(false);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sourceBefore);
    const counts = await page.evaluate(async () => {
      const api = (window as unknown as DesktopTestWindow).electronAPI!;
      const primers = (await api.db.select(`SELECT COUNT(*) AS count FROM primers`))[0].count;
      const oligos = (
        await window.electronAPI.lims.queryEntities({
          kind: 'oligo',
          includeArchived: true,
          limit: 1,
        })
      ).length;
      return { primers, oligos };
    });
    expect(counts).toEqual({ primers: 0, oligos: 0 });
    expect(
      workspace.git('rev-parse HEAD'),
      workspace.git(`log --format=%s ${headBefore}..HEAD`)
    ).toBe(headBefore);
    expect(workspace.git('status --porcelain')).toBe('');
  });
});

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
  });
});
