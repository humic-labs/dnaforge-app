// @electron-lane linux
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  test as electronTest,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { showStructureSequence } from './helpers/structure-viewer-controls';
import {
  captureNativeClipboardFormats,
  restoreNativeClipboardFormats,
} from './helpers/native-clipboard-formats';

const repo = resolve(__dirname, '../..');
const cif = readFileSync(join(repo, 'test-fixtures/structure-complexes/rcsb/6MX1.cif'), 'utf8');
const test = electronTest.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'e2e819-focus', fixture: 'mg1655Complete' });
    await use(workspace);
    workspace.cleanup();
  },
});

test('structure canvas and chain table own shortcuts; DNA controls pass @tripwire', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  test.setTimeout(150_000);
  const dna = workspace
    .readFile()
    .split(/\nORIGIN\s*\n/)[1]
    .split('//')[0]
    .replace(/[^a-z]/gi, '');
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const sentinel = 'E2E819_NATIVE_SENTINEL_20261014';
  const backup = await electronApp.evaluate(captureNativeClipboardFormats);
  let passed = false;
  let runtimeIdentity: unknown;
  const rows: unknown[] = [];
  const snapshot = () =>
    page.evaluate(() => ({
      dna: document.querySelector('[data-testid="selection-length"]')?.textContent ?? null,
      structure:
        document.querySelector('[data-testid="structure-selection-count"]')?.textContent ?? null,
      active:
        (document.activeElement as HTMLElement)?.dataset.testid ?? document.activeElement?.tagName,
    }));
  const command = process.platform === 'darwin' ? 'Meta' : 'Control';
  const press = (key: string) => page.keyboard.press(key);
  const nativeClipboard = () => electronApp.evaluate(({ clipboard }) => clipboard.readText());
  const expectClipboardUnchanged = async () => {
    const deadline = performance.now() + 1500;
    let changed = false;
    await expect
      .poll(
        async () => {
          changed ||= (await nativeClipboard()) !== sentinel;
          return { changed, complete: performance.now() >= deadline };
        },
        { timeout: 5000, intervals: [50, 100] }
      )
      .toEqual({ changed: false, complete: true });
  };

  try {
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    await page.evaluate((cif) => {
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/external/structure/bytes')) {
          const request = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
          if (!JSON.stringify(request).toUpperCase().includes('6MX1'))
            throw new Error('Unexpected structure fixture request');
          return new Response(cif, {
            status: 200,
            headers: {
              'Content-Type': 'chemical/x-cif',
              'X-Structure-Format': 'mmcif',
              'X-External-Id': 'RCSB:6MX1:ENTRY',
            },
          });
        }
        return original(input, init);
      };
    }, cif);
    const structure = {
      kind: 'pdb' as const,
      pdbId: '6MX1',
      providerIdentityKey: 'RCSB:6MX1:ENTRY',
    };
    const candidate = {
      id: 'rcsb:RCSB:6MX1:ENTRY',
      provider: 'pdb' as const,
      structure,
      label: '6MX1',
      group: 'rcsb' as const,
      rank: 1,
      metadata: { pdbId: '6MX1', chainCount: 2 },
      provenance: { resolverSource: 'protein_sequence' as const, identity: 1 },
    };
    await page.evaluate(
      (result) => {
        if (!window.__test) throw new Error('Electron test bridge is unavailable');
        window.__test.setStructureDrawerResolverResultForTest(result);
      },
      {
        source: 'protein_sequence' as const,
        identity: 1,
        structure,
        recommendedCandidateId: candidate.id,
        candidates: [candidate],
      }
    );
    const opened = await page.evaluate(
      ({ path, label }) => {
        if (!window.__test) throw new Error('Electron test bridge is unavailable');
        return window.__test.openStructureDrawerForCdsLabel(path, label);
      },
      { path: documentId, label: 'thrA' }
    );
    expect(opened).toMatchObject({ ok: true });
    await page.getByTestId('structure-candidate-row').filter({ hasText: '6MX1' }).click();
    await expect(page.getByTestId('structure-3d-panel')).toHaveAttribute(
      'data-render-state',
      'loaded',
      { timeout: 45_000 }
    );
    await showStructureSequence(page.getByTestId('structure-3d-panel'));
    await expect(page.getByTestId('chain-selection-toggle-A')).toBeVisible();
    await expect(page.getByTestId('chain-selection-toggle-B')).toBeVisible();
    runtimeIdentity = await page.evaluate(async () => {
      const provenance = await window.electronAPI.runtime.getProvenance();
      return {
        kind: provenance.kind,
        appVersion: provenance.appVersion,
        isPackaged: provenance.isPackaged,
        isReleaseBuild: provenance.isReleaseBuild,
        appPath: provenance.appPath,
        execPath: provenance.execPath,
        userDataPath: provenance.userDataPath,
        projectRoot: provenance.projectRoot,
        buildSourceFingerprint: provenance.buildSourceFingerprint,
        sidecarSourceFingerprint: provenance.sidecarSourceFingerprint,
      };
    });
    await assertCanvasHasContent(page, 'sequence-viewer-container', {
      bandTopY: 40,
      bandHeight: 150,
    });

    const dnaCanvas = page.getByTestId('sequence-canvas-interactive');
    const structureSurface = page.getByTestId('structure-canvas-focus-surface');
    const structureCanvas = structureSurface.locator('canvas');
    const chain = page.getByTestId('chain-selection-toggle-A');
    const focusDNA = () => dnaCanvas.click({ position: { x: 40, y: 65 } });
    const clearDNA = async () => {
      await focusDNA();
      await press('Escape');
      expect((await snapshot()).dna).toBeNull();
    };
    const selectDNA = async () => {
      await focusDNA();
      await press(`${command}+a`);
      expect((await snapshot()).dna).toBe('4641652 bp');
    };
    for (const surface of ['structure-canvas', 'chain-table'] as const) {
      await test.step(
        surface === 'structure-canvas' ? 'Structure canvas shortcuts' : 'Chain table shortcuts',
        async () => {
          const focus = async () => {
            if (surface === 'structure-canvas') await structureSurface.focus();
            else await chain.focus();
          };
          await clearDNA();
          if (await page.getByTestId('structure-clear-selection-button').count())
            await page.getByTestId('structure-clear-selection-button').click();
          if (surface === 'structure-canvas')
            await structureCanvas.click({ position: { x: 30, y: 180 } });
          await focus();
          await press(`${command}+a`);
          await expect(page.getByTestId('structure-selection-count')).toHaveText(
            '311 residues selected'
          );
          expect((await snapshot()).dna).toBeNull();
          rows.push({ surface, shortcut: 'Cmd-A', status: 'passed', state: await snapshot() });

          await selectDNA();
          await focus();
          await press('Escape');
          await expect(page.getByTestId('structure-selection-count')).toHaveCount(0);
          expect((await snapshot()).dna).toBe('4641652 bp');
          rows.push({ surface, shortcut: 'Escape', status: 'passed', state: await snapshot() });

          await focus();
          await press(`${command}+a`);
          await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), sentinel);
          await press(`${command}+c`);
          await expectClipboardUnchanged();
          rows.push({
            surface,
            shortcut: 'Cmd-C with DNA selected',
            status: 'passed',
            oracle: 'No DNA copy fallthrough; structure-copy payload remains undefined',
            state: await snapshot(),
          });

          await clearDNA();
          await focus();
          await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), sentinel);
          await press(`${command}+c`);
          await expectClipboardUnchanged();
          rows.push({
            surface,
            shortcut: 'Cmd-C structure-only',
            status: 'unknown',
            oracle: 'Native sentinel retained; positive structure-copy format is undefined',
          });
        }
      );
    }
    await test.step('Blank canvas click', async () => {
      await selectDNA();
      await structureSurface.focus();
      await press(`${command}+a`);
      await expect(page.getByTestId('structure-selection-count')).toHaveText(
        '311 residues selected'
      );

      await structureCanvas.click({ position: { x: 30, y: 180 }, modifiers: [command] });
      await expect(page.getByTestId('structure-selection-count')).toHaveText(
        '311 residues selected'
      );
      rows.push({ surface: 'structure-canvas', gesture: 'Modified blank click', status: 'passed' });

      const bounds = await structureCanvas.boundingBox();
      if (!bounds) throw new Error('Structure canvas has no pointer bounds');
      await page.mouse.move(bounds.x + 30, bounds.y + 180);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 90, bounds.y + 220, { steps: 8 });
      await page.mouse.up();
      await expect(page.getByTestId('structure-selection-count')).toHaveText(
        '311 residues selected'
      );
      rows.push({ surface: 'structure-canvas', gesture: 'Canvas drag', status: 'passed' });

      await structureCanvas.click({ position: { x: 30, y: 180 } });
      await expect(page.getByTestId('structure-selection-count')).toHaveCount(0);
      await expect(chain).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('chain-selection-toggle-B')).toHaveAttribute(
        'aria-pressed',
        'false'
      );
      expect((await snapshot()).dna).toBe('4641652 bp');
      const pick = await page.evaluate(
        () =>
          (
            window as typeof window & {
              __WAYPOINT_MOLSTAR_EMPTY_CLICK__?: {
                last: {
                  primaryCanvasClassification?: string;
                  calledBlankPrimaryCanvasClick?: boolean;
                };
              };
            }
          ).__WAYPOINT_MOLSTAR_EMPTY_CLICK__?.last
      );
      expect(pick).toMatchObject({
        primaryCanvasClassification: 'empty',
        calledBlankPrimaryCanvasClick: true,
      });
      rows.push({
        surface: 'structure-canvas',
        gesture: 'Plain blank click after Cmd-A',
        status: 'passed',
        state: await snapshot(),
        pick,
      });
    });
    await test.step('DNA controls', async () => {
      await clearDNA();
      await selectDNA();
      rows.push({ surface: 'dna', shortcut: 'Cmd-A', status: 'passed' });
      await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), sentinel);
      await press(`${command}+c`);
      await expect
        .poll(async () => hash(await nativeClipboard()), { timeout: 10_000 })
        .toBe(hash(dna));
      expect((await nativeClipboard()).length).toBe(4_641_652);
      rows.push({
        surface: 'dna',
        shortcut: 'Cmd-C',
        status: 'passed',
        length: dna.length,
        sha256: hash(dna),
      });
      await press('Escape');
      expect((await snapshot()).dna).toBeNull();
      rows.push({ surface: 'dna', shortcut: 'Escape', status: 'passed' });
    });
    if (await page.getByTestId('structure-clear-selection-button').count())
      await page.getByTestId('structure-clear-selection-button').click();
    passed = true;
  } finally {
    const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    const output = process.env.E2E819_EVIDENCE_DIR ?? testInfo.outputPath('e2e819');
    mkdirSync(output, { recursive: true });
    writeFileSync(
      join(output, 'journey.json'),
      JSON.stringify(
        {
          status: passed ? 'passed' : 'failed',
          sourceCommit,
          runtimeIdentity,
          fixture: {
            genbankSha256: hash(workspace.readFile()),
            cifSha256: hash(cif),
            pdbId: '6MX1',
            sourceFeature: 'thrA 337-2799',
          },
          rows,
        },
        null,
        2
      )
    );
    await electronApp.evaluate(restoreNativeClipboardFormats, backup);
    expect(await electronApp.evaluate(captureNativeClipboardFormats)).toEqual(backup);
  }
});
