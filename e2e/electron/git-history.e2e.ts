// @electron-lane linux
import {
  test as base,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { basename } from 'path';
import { sampleCanvasBand } from '../helpers/canvas-pixel-assertions';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { declareStandaloneGenBank } from './fixtures/standalone-genbank';

function replaceFirstOriginBlock(genbank: string, bases: string): string {
  const edited = genbank.replace(/^(ORIGIN[^\n]*\n\s*1 )[a-z]{10}/im, `$1${bases}`);
  if (edited === genbank) throw new Error('The fixture has no first ORIGIN block to edit.');
  return edited;
}

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    declareStandaloneGenBank(workspace, basename(workspace.gbFile));
    workspace.git('add -- .forge/catalog.json');
    workspace.git('commit --amend --no-edit');
    await use(workspace);
  },
});

const committedHistory = test.extend({
  workspace: async ({ workspace }, use) => {
    workspace.editFile(replaceFirstOriginBlock(workspace.readFile(), 'TTTTTTTTTT'));
    workspace.git('add .');
    workspace.git('commit -m "Changed bases"');
    await use(workspace);
  },
});

test.describe('Git History Drawer', () => {
  test('git history drawer shows initial commit', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

    await page.locator('[data-testid="toolbar-git-history"]').click();

    await expect(page.locator('text=Initial version')).toBeVisible({ timeout: 5000 });
  });

  test('editing a file on disk shows changes in drawer', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

    const original = workspace.readFile();
    workspace.editFile(replaceFirstOriginBlock(original, 'NNNNNNNNNN'));

    await page.locator('[data-testid="toolbar-git-history"]').click();

    await expect(page.locator('text=/Changes \\(\\d+\\)/')).toBeVisible({ timeout: 15000 });

    const changeRows = page.locator('table tbody tr');
    await expect.poll(() => changeRows.count(), { timeout: 15000 }).toBeGreaterThan(0);
  });

  test('commit button creates a real git commit on disk', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

    workspace.editFile(replaceFirstOriginBlock(workspace.readFile(), 'CCCCCCCCCC'));

    await page.locator('[data-testid="toolbar-git-history"]').click();

    await expect(page.locator('text=/Changes \\(\\d+\\)/')).toBeVisible({ timeout: 15000 });

    await page.fill('input[placeholder="Describe your changes..."]', 'E2E test commit');
    await page.locator('button:has-text("Commit this file")').click();

    await expect(page.locator('text=E2E test commit')).toBeVisible({ timeout: 15000 });

    const log = workspace.git('log --oneline');
    const commits = log.split('\n').filter(Boolean);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toContain('E2E test commit');
    expect(commits[1]).toContain('Initial version');

    await expect(page.locator('text=E2E test commit')).toBeVisible({ timeout: 5000 });
  });

  test('discard changes reverts file on disk', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

    const original = workspace.readFile();

    workspace.editFile(replaceFirstOriginBlock(original, 'ZZZZZZZZZZ'));
    expect(workspace.readFile()).toContain('ZZZZZZZZZZ');

    await page.locator('[data-testid="toolbar-git-history"]').click();
    await expect(page.locator('text=Discard changes')).toBeEnabled({ timeout: 10000 });
    await page.locator('text=Discard changes').click();

    await expect(page.locator('text=Discard changes')).toBeDisabled({ timeout: 10000 });

    const reverted = workspace.readFile();
    expect(reverted).not.toContain('ZZZZZZZZZZ');
    expect(reverted).toBe(original);
  });

  committedHistory(
    'diff view shows comparison track when clicking Diff on a commit',
    async ({ page, workspace }, testInfo) => {
      const fileName = basename(workspace.gbFile);
      const originalBases = parseGenBankFull(
        workspace.git(`show 'HEAD~1:${fileName}'`)
      ).sequence.toUpperCase();
      const changedBases = parseGenBankFull(workspace.readFile()).sequence.toUpperCase();
      const changedPosition = Array.from(originalBases).findIndex(
        (base, index) => base !== changedBases[index]
      );
      expect(changedPosition).toBeGreaterThanOrEqual(0);

      await fileTreeItemByName(page, fileName).dblclick();
      await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });
      const documentId = await resolveSequenceDocumentId(page, workspace.gbFile);

      await page.locator('[data-testid="toolbar-git-history"]').click();

      const diffButtons = page.getByRole('button', { name: 'Diff', exact: true });
      await expect(diffButtons.first()).toBeVisible({ timeout: 5000 });

      await page.evaluate(() => {
        (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
      });
      await testInfo.attach('before-history-diff', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await diffButtons.last().click();

      await expect(page.getByRole('button', { name: 'Hide diff', exact: true })).toBeVisible();
      await expect(page.getByText('Alignment', { exact: true })).toBeVisible();
      const viewer = page.getByTestId('shared-sequence-read-viewer');
      await expect(viewer).toBeVisible();
      await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
      const laneId = (await viewer.getAttribute('data-read-lane-ids'))?.split(',')[0] ?? '';
      expect(laneId).toMatch(/^alignment-query-/);
      expect(laneId).toBe(`alignment-query-${documentId}`);
      const diagnostics = () =>
        page.evaluate(
          ({ id, position, documentId }) => {
            const runtime = window as unknown as {
              __webglRendererByProduct?: {
                indexed?: {
                  getSequencePaintSnapshot(): {
                    kind: string;
                    visible: boolean;
                    forwardGlyphs: number;
                    secondaryGlyphs: number;
                    visibleStart: number | null;
                    visibleEnd: number | null;
                  } | null;
                  getRendererDebugSnapshot(): {
                    laneContract: { chromosomeId: string | null };
                    sequenceTrack?: {
                      nucleotideStrikes: Array<{
                        start: number;
                        end: number;
                        x1: number;
                        x2: number;
                      }>;
                      nucleotideHighlights: Array<{
                        start: number;
                        end: number;
                        kind: string;
                        source: string;
                        width: number;
                        height: number;
                      }>;
                    } | null;
                  };
                };
              };
            };
            const renderer = runtime.__webglRendererByProduct?.indexed;
            const paint = renderer?.getSequencePaintSnapshot();
            const laneMatches = document
              .querySelector('[data-testid="shared-sequence-read-viewer"]')
              ?.getAttribute('data-read-lane-ids')
              ?.split(',')
              .includes(id);
            const snapshot = renderer?.getRendererDebugSnapshot();
            const rendererMatches = snapshot?.laneContract.chromosomeId === documentId;
            const visibleAlignment =
              paint?.kind === 'alignment' && paint.visible && laneMatches && rendererMatches;
            const marks = snapshot?.sequenceTrack?.nucleotideHighlights ?? [];
            const strikes = snapshot?.sequenceTrack?.nucleotideStrikes ?? [];
            const mutationColumns = new Set<number>();
            for (const mark of marks) {
              if (
                !['insertion', 'deletion', 'substitution'].includes(mark.kind) ||
                mark.width <= 0 ||
                mark.height <= 0
              )
                continue;
              const start = Math.max(mark.start, paint?.visibleStart ?? 0);
              const end = Math.min(mark.end, paint?.visibleEnd ?? 0);
              for (let column = Math.ceil(start); column < end; column++)
                mutationColumns.add(column);
            }
            for (const strike of strikes) {
              if (strike.x2 <= strike.x1) continue;
              const start = Math.max(strike.start, paint?.visibleStart ?? 0);
              const end = Math.min(strike.end, paint?.visibleEnd ?? 0);
              for (let column = Math.ceil(start); column < end; column++)
                mutationColumns.add(column);
            }
            return {
              kind: paint?.kind ?? 'missing',
              visible: paint?.visible ?? false,
              laneMatches: laneMatches === true,
              rendererMatches,
              actualRendererChromosomeId: snapshot?.laneContract.chromosomeId ?? null,
              expectedNativeDocumentId: documentId,
              sceneLaneId: id,
              forwardGlyphs: paint?.forwardGlyphs ?? 0,
              secondaryGlyphs: paint?.secondaryGlyphs ?? 0,
              baseGlyphs: visibleAlignment
                ? Math.min(paint.forwardGlyphs, paint.secondaryGlyphs)
                : 0,
              mutationColumns: visibleAlignment ? mutationColumns.size : 0,
              requestedNavigationBp: position,
              mutationMarks: marks,
              deletionStrikes: strikes,
            };
          },
          { id: laneId, position: changedPosition, documentId }
        );
      try {
        await expect.poll(async () => (await diagnostics())?.baseGlyphs ?? 0).toBeGreaterThan(0);

        await page.evaluate((position) => {
          const runtime = window as unknown as {
            __test?: { workspaceViewer?: { scrollToBp: (bp: number) => void } };
          };
          if (!runtime.__test?.workspaceViewer)
            throw new Error('Sequence navigation is unavailable');
          runtime.__test.workspaceViewer.scrollToBp(position);
        }, changedPosition);
        await expect
          .poll(async () => (await diagnostics())?.mutationColumns ?? 0)
          .toBeGreaterThan(0);

        await expect
          .poll(
            async () =>
              (await sampleCanvasBand(page, 'shared-sequence-read-viewer')).redGreenPixels,
            { timeout: 15000 }
          )
          .toBeGreaterThan(10);
        await testInfo.attach('after-history-diff', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      } catch (error) {
        await diagnostics()
          .then((state) =>
            testInfo.attach('history-diff-owned-render-state.json', {
              body: JSON.stringify(state),
              contentType: 'application/json',
            })
          )
          .catch(() => {
            testInfo.annotations.push({
              type: 'secondary-diagnostic-unavailable',
              description:
                'Owned renderer state could not be attached after the rendering assertion failure.',
            });
          });
        await page
          .screenshot()
          .then((body) =>
            testInfo.attach('history-diff-render-failure', { body, contentType: 'image/png' })
          )
          .catch(() => {
            testInfo.annotations.push({
              type: 'secondary-diagnostic-unavailable',
              description: 'The failure screenshot could not be attached.',
            });
          });
        throw error;
      }
    }
  );
});
