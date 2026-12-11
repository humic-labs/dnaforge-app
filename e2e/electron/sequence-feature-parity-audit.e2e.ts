// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { basename } from 'node:path';
import { parseGenBankFull, reverseComplement } from '@waypoint/sequence-utils';
import type { Page } from '@playwright/test';
import {
  test as base,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  scrollWrapToPosition,
  wrapNucleotidePoint,
  wrapNucleotidePoints,
} from '../helpers/wrap-viewer';
import { sampleCanvasBand } from '../helpers/canvas-pixel-assertions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{
  auditFixture: 'smallCircular' | 'mg1655Complete';
  workspace: TestWorkspace;
}>({
  auditFixture: ['smallCircular', { option: true }],
  workspace: async ({ auditFixture }, use) => {
    const workspace = createTestWorkspace({ name: 'canvas-webgl-parity', fixture: auditFixture });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  const packets = await page.evaluate(() => ({
    packets: (window as unknown as DesktopTestWindow).__parityPointerPackets,
    anchor: (
      window as unknown as DesktopTestWindow
    ).__sequenceViewerDiagnostics?.viewportAnchor?.(),
    selections: (window as unknown as DesktopTestWindow).__test?.workspaceSelection,
  }));
  await info.attach('parity-native-pointer-packets', jsonAttachment(packets));
});

async function openWorkspaceSequence(page: Page, workspace: TestWorkspace): Promise<string> {
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
    (window as unknown as DesktopTestWindow).__parityPointerPackets = [];
    for (const type of ['mousedown', 'mousemove', 'mouseup', 'click']) {
      document.addEventListener(
        type,
        (event) => {
          const e = event as MouseEvent;
          if (!(e.target instanceof HTMLCanvasElement)) return;
          const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
          const packets = (window as unknown as DesktopTestWindow).__parityPointerPackets;
          packets.push({
            type,
            x: e.clientX,
            y: e.clientY,
            buttons: e.buttons,
            target: e.target.dataset.testid,
            trusted: e.isTrusted,
            hit: diagnostics?.hitTargetAt?.(e.clientX, e.clientY),
            anchor: diagnostics?.viewportAnchor?.(),
          });
          if (packets.length > 100) packets.shift();
        },
        true
      );
    }
  });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  return resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
}

async function dragExactRange(page: Page, documentId: string, fromBp: number, toBp: number) {
  await page.keyboard.press('Escape');
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (window as unknown as DesktopTestWindow).__test.workspaceSelection[id]?.selection?.kind,
        documentId
      )
    )
    .not.toBe('range');
  await scrollWrapToPosition(page, Math.floor((fromBp + toBp) / 2));
  const [from, to] = await wrapNucleotidePoints(page, [fromBp, toBp]);
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await canvas.dragTo(canvas, { sourcePosition: from, targetPosition: to });
  await expect
    .poll(() =>
      page.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.workspaceSelection[id]?.selection,
        documentId
      )
    )
    .toMatchObject({ kind: 'range', start: fromBp - 1, end: toBp - 1 });
  const point = await wrapNucleotidePoint(page, Math.floor((fromBp + toBp) / 2));
  await canvas.click({ button: 'right', position: point });
  const menu = page.getByTestId('sequence-context-menu');
  await expect(menu).toBeVisible();
  for (const name of ['Create Forward Primer →', 'Create Reverse Primer ←', 'Attach Primers']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  return menu;
}

for (const fixture of ['smallCircular', 'mg1655Complete'] as const) {
  test.describe(`native primer interactions after layout changes: ${fixture}`, () => {
    test.use({ auditFixture: fixture });
    test('real drag preserves forward/reverse primer bases and Attach scope after keyboard zoom and resize', async ({
      page,
      workspace,
    }) => {
      test.setTimeout(120_000);
      const documentId = await openWorkspaceSequence(page, workspace);
      const source = parseGenBankFull(workspace.readFile()).sequence;
      const fromBp = fixture === 'mg1655Complete' ? 1_999_987 : 1000;
      const toBp = fixture === 'mg1655Complete' ? 2_000_010 : 1040;
      const selectedBases = source.slice(fromBp - 1, toBp);
      await page.getByTestId('toolbar-zoom-out').focus();
      await page.keyboard.press('Enter');
      await expect
        .poll(async () => Number(await page.getByTestId('sequence-pane-zoom-slider').inputValue()))
        .toBeLessThan(100);
      await page.setViewportSize({ width: 1160, height: 800 });

      for (const direction of ['forward', 'reverse'] as const) {
        const menu = await dragExactRange(page, documentId, fromBp, toBp);
        const name =
          direction === 'forward' ? 'Create Forward Primer →' : 'Create Reverse Primer ←';
        await menu.getByRole('menuitem', { name, exact: true }).click();
        const form = page.getByTestId('primer-creation-form');
        await expect(form).toBeVisible();
        await expect(page.getByTestId('primer-sequence-input')).toHaveValue(
          direction === 'forward' ? selectedBases : reverseComplement(selectedBases)
        );
        await form.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(form).toBeHidden();
        await page.getByTestId('toolbar-primers').click();
        await expect(page.getByTestId('primers-drawer')).toBeHidden();
      }

      const menu = await dragExactRange(page, documentId, fromBp, toBp);
      const selectionScope = await page.evaluate(
        (id) =>
          (window as unknown as DesktopTestWindow).__test.canvasInteraction[id]?.canvasSelection,
        documentId
      );
      expect(selectionScope).toBeTruthy();
      await menu.getByRole('menuitem', { name: 'Attach Primers', exact: true }).click();
      await expect(page.getByTestId('primer-search-panel')).toBeVisible();
      await expect(page.getByTestId('region-mode-select')).toHaveValue('custom');
      await expect(page.getByTestId('region-start-input')).toHaveValue(
        String(selectionScope.start)
      );
      await expect(page.getByTestId('region-end-input')).toHaveValue(String(selectionScope.end));
      await expect(page.getByTestId('primer-search-panel')).toHaveAttribute(
        'data-has-searched',
        'false'
      );
    });
  });
}

test('wrapped scientific surface repaints dark/light theme and remains selectable', async ({
  page,
  workspace,
}) => {
  const documentId = await openWorkspaceSequence(page, workspace);
  const options = {
    canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    bandTopY: 0,
    bandHeight: 20,
  };
  const luminance = async () =>
    (await sampleCanvasBand(page, 'sequence-viewer-container', options)).avgLuminance;
  await expect.poll(luminance).toBeGreaterThan(180);
  await page.getByRole('button', { name: 'Switch to dark mode', exact: true }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect.poll(luminance).toBeLessThan(110);
  await dragExactRange(page, documentId, 1000, 1040);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await expect.poll(luminance).toBeGreaterThan(180);
});
