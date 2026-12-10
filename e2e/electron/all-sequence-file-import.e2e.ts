// @electron-lane linux
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import roster from '../../test-fixtures/import-formats/journeys.json';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'import-matrix', fixture: 'mg1655AtpG' });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

const root = join(__dirname, '../..');
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const cases = roster.formats.flatMap((format) =>
  format.extensions.map((extension) => ({ ...format, extension, id: `${format.id}:${extension}` }))
);
for (const [formatId, extension] of [
  ['snapgene', 'DNA'],
  ['fasta-dna', 'DNAS'],
]) {
  const format = roster.formats.find((format) => format.id === formatId)!;
  cases.push({ ...format, extension, id: `${format.id}:${extension}` });
}

async function readChromatogramCalls(page: Page, length: number) {
  const viewer = page.getByTestId('external-chromatogram-preview');
  await expect(viewer).toBeVisible();
  const pointer = viewer.getByTestId('sequence-viewer-1d-pointer');
  await pointer.focus();
  return pointer.evaluate(async (element, count) => {
    const call = element
      .closest('[data-testid="external-chromatogram-preview"]')
      ?.querySelector('[data-testid="external-chromatogram-call"]');
    if (!call) throw new Error('Missing chromatogram base and Phred readout');
    let sequence = '';
    const quality: number[] = [];
    for (let position = 1; position <= count; position++) {
      const match = /^Base (\d+) · ([A-Z]) · Phred (\d+)$/.exec(call.textContent ?? '');
      if (!match || Number(match[1]) !== position)
        throw new Error(`Unexpected chromatogram readout at base ${position}: ${call.textContent}`);
      sequence += match[2];
      quality.push(Number(match[3]));
      if (position === count) break;
      await new Promise<void>((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (!call.textContent?.startsWith(`Base ${position + 1} ·`)) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve();
        });
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error(`Chromatogram cursor stopped at base ${position}`));
        }, 2000);
        observer.observe(call, { characterData: true, subtree: true, childList: true });
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            cancelable: true,
          })
        );
      });
    }
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const circular = call.textContent?.startsWith('Base 1 ·') ?? false;
    if (!circular && !call.textContent?.startsWith(`Base ${count} ·`))
      throw new Error(`Unexpected final chromatogram position: ${call.textContent}`);
    return { sequence, quality, circular };
  }, length);
}

for (const source of cases) {
  test(`native file import journey ${source.id}`, async ({
    page,
    electronApp,
    workspace,
  }, testInfo) => {
    const parent = join(homedir(), '.waypoint-test');
    mkdirSync(parent, { recursive: true });
    const loose = mkdtempSync(join(parent, 'format-matrix-'));
    const stem = `native-${source.route === 'managed-dna' ? 'dna-' : ''}${source.id.replace(':', '-')}`;
    const sourcePath = join(loose, `${stem}.${source.extension}`);
    copyFileSync(join(root, source.fixture), sourcePath);
    const original = readFileSync(sourcePath);
    expect(digest(original)).toBe(source.sha256);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await installOpenDialogQueue(electronApp, [[sourcePath]]);
      if (source.route === 'managed-dna') {
        const picker = await openRootAddPicker(page, workspace.dir);
        await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
        await page
          .getByRole('menu', { name: 'DNA sequences actions' })
          .getByRole('menuitem', { name: 'Import', exact: true })
          .click();
      } else {
        await electronApp.evaluate(({ Menu }) => {
          const pending = [...(Menu.getApplicationMenu()?.items ?? [])];
          while (pending.length > 0) {
            const item = pending.shift()!;
            if (item.label === 'Import Files...') {
              setTimeout(() => item.click(), 0);
              return;
            }
            if (item.submenu) pending.push(...item.submenu.items);
          }
          throw new Error('Import Files application-menu item missing');
        });
      }
      const wizard = page.getByTestId('import-wizard');
      await expect(wizard).toBeVisible();
      await expect(wizard.getByRole('alert')).toHaveCount(0);
      if (source.route !== 'managed-dna') {
        await wizard.getByTestId('import-destination-button').click();
        await page
          .getByTestId('import-destination-tree')
          .locator('[data-testid^="import-folder-picker-folder-"]')
          .first()
          .click();
        await page.getByRole('button', { name: 'Use folder' }).click();
      }
      await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
      const calls = await readOpenDialogCalls(electronApp);
      expect(calls).toHaveLength(1);
      expect(calls[0].returnedPaths).toEqual([sourcePath]);
      if (source.route === 'managed-dna') {
        const extensions = calls[0].filters?.flatMap((filter) => filter.extensions);
        expect(extensions).toContain(source.extension.toLowerCase());
        expect(extensions).not.toContain('*');
      } else {
        expect(calls[0].filters).toEqual([{ name: 'All files', extensions: ['*'] }]);
      }
      await wizard.getByTestId('import-confirm').click();
      await expect(wizard).toHaveCount(0);
      const managed = source.route === 'managed-dna';
      const packaged =
        (source.id.startsWith('sanger:') || source.id.startsWith('fasta-protein:')) &&
        (await page.evaluate(
          () => 'readProjectPreviewPresentation' in window.electronAPI.fileAssociations
        ));
      const entry = join(workspace.dir, managed || packaged ? stem : basename(sourcePath));
      const archived = join(entry, 'original', basename(sourcePath));
      const marker = join(entry, '.forge/source-document.json');
      const product = managed
        ? join(entry, `${stem}.${source.id.startsWith('genbank:') ? source.extension : 'gb'}`)
        : packaged
          ? archived
          : entry;
      await expect
        .poll(
          () =>
            existsSync(product) &&
            (!managed || existsSync(join(entry, '.forge/plasmid.json'))) &&
            (!packaged || existsSync(marker))
        )
        .toBe(true);
      expect(readFileSync(sourcePath)).toEqual(original);
      if (!managed || source.id.startsWith('genbank:'))
        expect(readFileSync(product)).toEqual(original);
      if (packaged) {
        const sanger = source.id.startsWith('sanger:');
        expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({
          schema: 'dnaforge.source-document.v1',
          sourceName: basename(sourcePath),
          sha256: source.sha256,
          projectIdentity: expect.stringMatching(/^[a-f0-9]{64}$/),
          familyId: sanger ? 'chromatogram' : 'fasta',
          presentation: sanger ? 'chromatogram' : 'fasta-collection',
          files: expect.arrayContaining([
            { path: 'original/' + basename(sourcePath), sha256: source.sha256 },
          ]),
        });
        expect(existsSync(join(workspace.dir, basename(sourcePath)))).toBe(false);
      }
      if (source.id.startsWith('snapgene:')) {
        const meta = JSON.parse(readFileSync(join(entry, '.forge/plasmid.json'), 'utf8'));
        const evidence = meta.members.find(
          (member: { role: string }) => member.role === 'evidence-input'
        );
        expect(evidence).toMatchObject({ replaceable: false });
        expect(readFileSync(join(entry, evidence.path))).toEqual(original);
      }
      const row = page
        .locator(`[data-testid="file-tree-item"][data-entry-path="${entry}"]`)
        .first();
      await expect(row).toBeVisible();
      if (source.id.startsWith('sanger:')) {
        await page.evaluate(() => {
          (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
        });
      }
      const drawCount = () => page.evaluate(() => window.__traceProbe?.totalInvocations ?? 0);
      let previousDraws = packaged ? await drawCount() : 0;
      await expect(row).not.toHaveAttribute('data-document-availability', /^(checking|blocked)$/);
      await row.dblclick();
      let openedSequence = '';
      let tracePaint: {
        channelStrokes: number;
        curveSegments: number;
        qualityBars: number;
        baseGlyphs: number;
      } | null = null;
      let annotationNames: string[] = [];
      const readOpened = async () => {
        if (packaged && source.id.startsWith('fasta-protein:')) {
          const viewer = page.getByRole('region', { name: 'FASTA sequences' });
          await expect(viewer.getByText(`Protein-like · ${source.length} symbols`)).toBeVisible();
          const residues = viewer.getByLabel('Sequence', { exact: true });
          await expect(residues).toBeVisible();
          return { sequence: await residues.innerText(), quality: undefined };
        }
        if (packaged && source.id.startsWith('sanger:')) {
          const viewer = page.getByTestId('external-chromatogram-preview');
          await expect(viewer.getByText(new RegExp(`${source.length} base calls`))).toBeVisible();
          const draw = () =>
            page.evaluate(
              (after) =>
                window.__traceProbe?.drawCalls.find(
                  (call) =>
                    call.invocation > after &&
                    call.channelStrokes === 4 &&
                    call.lineTos > 50 &&
                    call.phredBars > 0 &&
                    call.letterGlyphs > 0
                ),
              previousDraws
            );
          await expect.poll(draw).toBeTruthy();
          const painted = (await draw())!;
          tracePaint = {
            channelStrokes: painted.channelStrokes,
            curveSegments: painted.lineTos,
            qualityBars: painted.phredBars,
            baseGlyphs: painted.letterGlyphs,
          };
          await assertCanvasHasContentEventually(page, 'external-chromatogram-preview', {
            minNonBackground: 200,
          });
          const calls = await readChromatogramCalls(page, source.length);
          expect(calls.circular).toBe(source.circular);
          return calls;
        }
        if (source.id.startsWith('fasta-protein:')) {
          const viewer = page.getByTestId('protein-sequence-tab');
          await expect(viewer).toBeVisible();
          await expect(page.getByTestId('protein-tab-error')).toHaveCount(0);
          const residues = viewer.getByTestId('protein-residue-track').locator('[data-position]');
          await expect(residues).toHaveCount(source.length);
          return { sequence: (await residues.allTextContents()).join(''), quality: undefined };
        }
        await expect(page.getByTestId('sequence-loaded')).toBeVisible();
        const result = await page.evaluate(
          ({ stem, name }) => {
            const tab = Object.values(window.__test!.getCanvasStore().panels)
              .flatMap((panel) => panel.tabs)
              .find((tab) => tab.type === 'sequence' && (tab.label === stem || tab.label === name));
            const sequence = tab?.entityId
              ? window.__test!.getSequenceStore().getSequence(tab.entityId)
              : undefined;
            return sequence
              ? {
                  sequence: sequence.sequence,
                  quality: sequence.quality,
                  circular: sequence.circular,
                  annotations: sequence.annotations.map((annotation) => ({
                    name: annotation.name,
                    type: annotation.type,
                    start: annotation.start,
                    end: annotation.end,
                    direction: annotation.direction,
                  })),
                }
              : null;
          },
          { stem, name: basename(sourcePath) }
        );
        expect(result).not.toBeNull();
        expect(result!.circular).toBe(source.circular);
        annotationNames = result!.annotations.map((annotation) => annotation.name);
        if ('annotationCount' in source && source.annotationCount) {
          expect(result!.annotations).toHaveLength(source.annotationCount);
          expect(result!.annotations.map((annotation) => annotation.name)).toEqual(
            expect.arrayContaining(source.primerNames)
          );
        }
        if (source.id.startsWith('sanger:')) {
          const viewer = page.getByTestId('shared-sequence-read-viewer');
          await expect(viewer).toBeVisible();
          const laneId = (await viewer.getAttribute('data-read-lane-ids'))?.split(',')[0] ?? '';
          const diagnostics = () =>
            page.evaluate((id) => {
              const runtime = window as unknown as {
                __webglRendererByProduct?: {
                  indexed?: {
                    getTrackDiagnostics(trackId: string): {
                      channelStrokes: number;
                      curveSegments: number;
                      qualityBars: number;
                      baseGlyphs: number;
                    } | null;
                  };
                };
              };
              return runtime.__webglRendererByProduct?.indexed?.getTrackDiagnostics(id) ?? null;
            }, laneId);
          await expect.poll(diagnostics).toMatchObject({ channelStrokes: 4 });
          const painted = await diagnostics();
          tracePaint = painted;
          expect(painted!.curveSegments).toBeGreaterThan(50);
          expect(painted!.qualityBars).toBeGreaterThan(0);
          expect(painted!.baseGlyphs).toBeGreaterThan(0);
          await assertCanvasHasContentEventually(page, 'shared-sequence-read-viewer', {
            canvasSelector: 'canvas',
            minNonBackground: 200,
          });
        } else {
          const paintDeadline = Date.now() + 30000;
          const remainingPaintMs = () => {
            const remaining = paintDeadline - Date.now();
            expect(
              remaining,
              'Sequence canvas readiness and paint share the 30s deadline'
            ).toBeGreaterThan(0);
            return remaining;
          };
          const canvas = page
            .getByTestId('sequence-viewer-container')
            .getByTestId('sequence-canvas-main');
          await expect(canvas).toBeVisible({ timeout: remainingPaintMs() });
          await expect(canvas).toHaveAttribute('data-render-status', 'ready', {
            timeout: remainingPaintMs(),
          });
          await assertCanvasHasContentEventually(
            page,
            'sequence-viewer-container',
            {
              canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
              minNonBackground: 200,
            },
            { timeout: remainingPaintMs() }
          );
        }
        return result!;
      };
      const opened = await readOpened();
      openedSequence = opened.sequence;
      const quality = opened.quality;
      expect(openedSequence).toHaveLength(source.length);
      expect(digest(openedSequence.toUpperCase())).toBe(source.sequenceSha256);
      if ('qualitySha256' in source && source.qualitySha256) {
        expect(quality).toHaveLength(source.length);
        expect(digest(Uint8Array.from(quality!))).toBe(source.qualitySha256);
      }
      await page.evaluate(() => window.__test!.closeAllTabs());
      if (packaged) {
        await expect(page.getByTestId('external-chromatogram-preview')).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'FASTA sequences' })).toHaveCount(0);
        previousDraws = await drawCount();
      }
      await expect(row).not.toHaveAttribute('data-document-availability', /^(checking|blocked)$/);
      await row.dblclick();
      const reopened = await readOpened();
      expect(reopened.sequence).toBe(openedSequence);
      expect(reopened.quality).toEqual(quality);
      expect(readFileSync(sourcePath)).toEqual(original);
      expect(errors).toEqual([]);
      await testInfo.attach('file-import-journey', {
        contentType: 'application/json',
        body: JSON.stringify({
          id: source.id,
          sourceSha256: digest(original),
          sequenceSha256: digest(openedSequence.toUpperCase()),
          qualitySha256: quality ? digest(Uint8Array.from(quality)) : null,
          annotationCount: annotationNames.length,
          annotationNames,
          tracePaint,
          nativePicker: true,
          copied: true,
          opened: true,
          painted: true,
          reopened: true,
          originalUnchanged: true,
          length: openedSequence.length,
          circular: source.circular,
          runtimeErrors: errors,
        }),
      });
    } finally {
      await restoreOpenDialog(electronApp);
      rmSync(loose, { recursive: true, force: true });
    }
  });
}
