// @electron-lane linux
import { wrapNucleotidePoint, scrollWrapToPosition } from '../helpers/wrap-viewer';
import { waitForStable } from '../helpers/wait-for-settled';

import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fixturePath } from './fixtures/git-workspace';
import { openEditableSequenceFixture } from './fixtures/editable-sequence';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  registerWebGLElectronDiagnostics,
  printWebGLElectronDiagnostics,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const PRIMARY_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-primer-designer-${process.pid}-${testInfo.workerIndex}`,
      testInfo.title.startsWith('E2E-3886:') ? { sidecarMode: 'isolated' } : {}
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      registerWebGLElectronDiagnostics(app, userData);
      await use(app);
    } finally {
      if (app && testInfo.status !== testInfo.expectedStatus) printWebGLElectronDiagnostics(app);
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

const WORKDIR = mkdtempSync(join(homedir(), '.waypoint-primer-e2e-'));
const SEQ_PATH = join(WORKDIR, 'ecoli-region.gb');
copyFileSync(fixturePath('linearReference'), SEQ_PATH);
const CENTER_BP = 400;
const SELECTION = { kind: 'range' as const, start: CENTER_BP - 15, end: CENTER_BP + 13 };

async function openSequenceInWrap(page: Page): Promise<void> {
  await openEditableSequenceFixture(page, SEQ_PATH);
  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await scrollWrapToPosition(page, CENTER_BP);
}

async function contextMenuClickPointForBp(
  page: Page,
  bp: number
): Promise<{ x: number; y: number }> {
  return wrapNucleotidePoint(page, bp);
}

async function setHighlightedRange(page: Page): Promise<void> {
  await page.evaluate(
    ({ path, selection }) => {
      const bridges = (window as unknown as DesktopTestWindow).__test?.sequenceSelection ?? {};
      const bridge = bridges[path] ?? bridges[Object.keys(bridges)[0]];
      if (!bridge) throw new Error('Missing sequence selection bridge');
      bridge.setSelection(selection);
    },
    { path: SEQ_PATH, selection: SELECTION }
  );
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const sel = (window as unknown as DesktopTestWindow).__test?.workspaceSelection ?? {};
          const k = Object.keys(sel)[0];
          return k ? sel[k]?.selection : null;
        }),
      { timeout: 5_000 }
    )
    .toMatchObject({ kind: 'range' });
}

async function menuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const s = getComputedStyle(el);
      return s.position === 'fixed' && s.zIndex === '10000';
    });
    return menus.flatMap((el) =>
      Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
    );
  });
}

async function clickCreateForwardPrimer(page: Page): Promise<void> {
  const handle = await page.evaluateHandle(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const s = getComputedStyle(el);
      return s.position === 'fixed' && s.zIndex === '10000';
    });
    for (const menu of menus)
      for (const b of Array.from(menu.querySelectorAll('button')))
        if ((b.textContent ?? '').trim() === 'Create Forward Primer →') return b;
    return null;
  });
  const el = handle.asElement();
  if (!el) throw new Error('Create Forward Primer menu item not found');
  await el.dispatchEvent('mousedown');
}

async function selectedPointClearOfPaneControls(page: Page): Promise<{ x: number; y: number }> {
  const canvas = await page.getByTestId('sequence-canvas-interactive').boundingBox();
  if (!canvas) throw new Error('The sequence canvas has no layout box');
  const controls = await page.getByTestId('sequence-pane-controls').boundingBox();
  const margin = 8;
  for (let step = 0; step <= SELECTION.end - SELECTION.start; step += 1) {
    const bp = CENTER_BP + (step % 2 === 0 ? -step / 2 : (step + 1) / 2);
    if (bp <= SELECTION.start || bp >= SELECTION.end) continue;
    const point = await contextMenuClickPointForBp(page, bp);
    const x = canvas.x + point.x;
    const y = canvas.y + point.y;
    const covered =
      controls !== null &&
      x >= controls.x - margin &&
      x <= controls.x + controls.width + margin &&
      y >= controls.y - margin &&
      y <= controls.y + controls.height + margin;
    if (!covered) return point;
  }
  throw new Error('Every selected base lies under the sequence pane controls');
}

async function openCreatePrimerForm(page: Page): Promise<void> {
  const pointer = page.getByTestId('sequence-canvas-interactive');
  const primary = await selectedPointClearOfPaneControls(page);
  const points = [
    primary,
    { x: primary.x - 6, y: primary.y },
    { x: primary.x + 6, y: primary.y },
    { x: primary.x, y: primary.y - 8 },
    { x: primary.x, y: primary.y + 8 },
  ];
  let last: string[] = [];
  for (const position of points) {
    await pointer.click({ button: 'right', position, force: true });

    await page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll('div')).some((el) => {
            const s = getComputedStyle(el);
            return s.position === 'fixed' && s.zIndex === '10000';
          }),
        null,
        { timeout: 2000 }
      )
      .catch(() => undefined);
    last = await menuLabels(page);
    if (last.includes('Create Forward Primer →')) {
      await clickCreateForwardPrimer(page);
      await expect(page.getByTestId('primer-creation-form')).toBeVisible({ timeout: 10_000 });
      return;
    }
    await page.keyboard.press('Escape').catch(() => undefined);
  }
  throw new Error(`Create Forward Primer not found. Last menu: ${JSON.stringify(last)}`);
}

async function readDraftPrimerGeometry(
  page: Page
): Promise<{ start: number; end: number; length: number; direction: string }> {
  const geometry = await readDraftPrimerGeometryIfReady(page);
  if (!geometry) throw new Error('Missing draft primer geometry');
  return geometry;
}

async function readDraftPrimerGeometryIfReady(
  page: Page
): Promise<{ start: number; end: number; length: number; direction: string } | null> {
  return page.evaluate((path) => {
    const byPath = (window as unknown as DesktopTestWindow).__sequencePrimerDebug ?? {};
    const debug = byPath[path] ?? byPath[Object.keys(byPath)[0]];
    return debug?.draftPrimerPreview ?? null;
  }, SEQ_PATH);
}

async function narrowPrimerDrawer(page: Page): Promise<void> {
  const handle = page.getByTestId('drawer-drag-handle');
  const handleBox = await handle.boundingBox();
  if (!handleBox) throw new Error('Missing primer drawer resize handle');
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + 140, handleBox.y + 40, { steps: 8 });
  await page.mouse.up();
}

test.describe('primer designer redesign', () => {
  test.afterAll(() => rmSync(WORKDIR, { recursive: true, force: true }));

  test('designs saturation pairs for an explicit CDS and invalidates an out-of-frame edit', async ({
    page,
  }) => {
    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);
    await page.getByTestId('primers-tab-saturation').click();
    await page.getByLabel('CDS start (1-based)').fill('201');
    await page.getByLabel('CDS end (inclusive)').fill('230');
    await page.getByLabel('Last residue', { exact: true }).fill('3');
    await expect(page.getByText('3 residues, 6 oligos.', { exact: false })).toBeVisible();
    const table = page.getByLabel('Oligo table (TSV)');
    const rows = (await table.inputValue()).split('\n').slice(1);
    expect(rows).toHaveLength(6);
    for (let index = 0; index < rows.length; index += 1) {
      const columns = rows[index].split('\t');
      expect(columns[1]).toBe(String(Math.floor(index / 2) + 1));
      expect(columns[6]).toBe('forward');
      expect(columns[7]).toHaveLength(43);
      expect(columns[7].slice(20, 23)).toBe(index % 2 === 0 ? 'NNK' : 'MNN');
    }
    await page.getByRole('combobox', { name: /^Degenerate codon/ }).selectOption('NNS');
    await expect(table).toHaveValue(/_NNS_F/);
    await page.getByRole('combobox', { name: /^Coding strand/ }).selectOption('reverse');
    await expect(table).toHaveValue(/\treverse\t/);
    expect((await table.inputValue()).split('\n')[1].split('\t').slice(0, 7)).toEqual([
      'V1_NNS_F',
      '1',
      'GTT',
      'V',
      '208',
      '250',
      'reverse',
    ]);
    await page.getByLabel('CDS end (inclusive)').fill('231');
    await expect(
      page.getByRole('region', { name: 'Saturation library' }).getByRole('alert')
    ).toContainText('multiple of three');
    await expect(table).toHaveCount(0);
  });

  test('modified primer entry preserves chemistry and its creation session', async ({
    page,
  }) => {
    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);

    const entry = page.getByTestId('primer-sequence-input');
    const originalSequence = await entry.inputValue();
    await entry.focus();
    await entry.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(0, 0));
    await entry.pressSequentially('/pho');
    const modifications = page.getByTestId('primer-modification-picker');
    await expect(modifications).toHaveAttribute('data-placement', 'below');
    const modificationBounds = await modifications.evaluate((menu) => {
      const bounds = menu.getBoundingClientRect();
      const field = document
        .querySelector('[data-testid="primer-sequence-input"]')!
        .getBoundingClientRect();
      const footer = menu
        .querySelector('[data-testid="primer-modification-catalog-link"]')!
        .getBoundingClientRect();
      return {
        below: bounds.top >= field.bottom,
        footerVisible: footer.bottom <= bounds.bottom,
        onScreen: bounds.bottom <= window.innerHeight,
      };
    });
    expect(modificationBounds).toEqual({ below: true, footerVisible: true, onScreen: true });
    await modifications.getByRole('option', { name: /5′ phosphorylation.*5Phos/i }).click();
    await expect(entry).toHaveAttribute('data-oligo-notation', `/5Phos/${originalSequence}`);
    await expect(entry).toHaveValue(`*${originalSequence}`);
    const modifiedSequence = `/5Phos/${originalSequence.slice(0, 10)}/iBiodT/${originalSequence.slice(11)}`;
    await entry.fill(modifiedSequence);
    const drawing = page.getByTestId('primer-render-preview');
    await drawing.scrollIntoViewIfNeeded();
    const drawingBox = await drawing.boundingBox();
    if (!drawingBox) throw new Error('Missing modified primer preview');
    const hover = page.getByTestId('primer-hover-tooltip');
    for (let offset = 2; offset < drawingBox.height - 2; offset += 2) {
      await page.mouse.move(drawingBox.x + drawingBox.width / 2, drawingBox.y + offset);
      if ((await hover.count()) && (await hover.textContent())?.includes('/iBiodT/')) break;
    }
    await expect(hover).toContainText('Internal Biotin-dT /iBiodT/');
    await expect(hover).toContainText('5′ phosphorylation /5Phos/');
    await expect(entry).toHaveAttribute('data-oligo-notation', modifiedSequence);
    await entry.focus();
    await entry.press(`${PRIMARY_MODIFIER}+a`);
    await entry.press(`${PRIMARY_MODIFIER}+c`);
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(modifiedSequence);
    const modifiedCell = page
      .getByTestId('primer-sequence-highlight')
      .locator('[data-vendor-code="iBiodT"]');
    await expect(modifiedCell).toHaveText('T');
    await modifiedCell.hover();
    await expect(page.getByTestId('primer-modification-token-preview')).toContainText(
      'Internal Biotin-dT'
    );
    await page.getByTestId('primer-name-input').fill('Retained primer draft');
    await page.getByTestId('entity-schema-field-notes').fill('Keep the selection context');
    const sessionGeometry = await readDraftPrimerGeometry(page);
    const sessionFolder = await page.getByTestId('primer-save-location-trigger').textContent();
    for (const tab of ['attached', 'find']) {
      await page.getByTestId(`primers-tab-${tab}`).click();
      await expect(page.getByTestId('primer-creation-form')).toBeHidden();
      expect(await readDraftPrimerGeometry(page)).toEqual(sessionGeometry);
      await page.getByTestId('primers-tab-create').click();
      await expect(entry).toHaveAttribute('data-oligo-notation', modifiedSequence);
      await expect(page.getByTestId('primer-name-input')).toHaveValue('Retained primer draft');
      await expect(page.getByTestId('entity-schema-field-notes')).toHaveValue(
        'Keep the selection context'
      );
      expect(await readDraftPrimerGeometry(page)).toEqual(sessionGeometry);
      expect(await page.getByTestId('primer-save-location-trigger').textContent()).toBe(
        sessionFolder
      );
    }
    await entry.fill(originalSequence);
  });

  test('primer controls fit a narrow pane and schema fields are directly editable', async ({
    page,
  }) => {
    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);
    await narrowPrimerDrawer(page);

    const input = page.getByTestId('primer-length-input');
    const bounds = await input.evaluate((input) => {
      const field = input.parentElement!;
      const cell = field.parentElement!;
      const allocated = cell.getBoundingClientRect();
      const controls = field.getBoundingClientRect();
      return { allocatedRight: allocated.right, controlsRight: controls.right };
    });
    expect(bounds.controlsRight).toBeLessThanOrEqual(bounds.allocatedRight);
    const previewPlacement = () =>
      page.getByTestId('primer-preview-box').evaluate((box) => {
        const rect = box.getBoundingClientRect();
        const field = document.querySelector('[data-testid="primer-sequence-input"]')!;
        const viewer = box.querySelector('[data-testid="sequence-viewer-1d"]')!;
        return {
          height: rect.height,
          fieldOffset: field.getBoundingClientRect().top - rect.top,
          rowHeight: Number(viewer.getAttribute('data-layout-sequence-row-height')),
          scrollLeft: Number(
            viewer
              .querySelector('[data-sequence-viewer1d-effective-scroll-left]')!
              .getAttribute('data-sequence-viewer1d-effective-scroll-left')
          ),
        };
      });
    await input.fill('13');
    await input.press('Enter');
    await expect.poll(() => readDraftPrimerGeometryIfReady(page)).toMatchObject({ length: 13 });
    await expect.poll(async () => (await previewPlacement()).scrollLeft).toBe(0);
    const shortPreview = await previewPlacement();
    expect(shortPreview.height).toBeLessThanOrEqual(80);
    await input.fill('200');
    await input.press('Enter');
    await expect.poll(() => readDraftPrimerGeometryIfReady(page)).toMatchObject({ length: 200 });
    await expect.poll(async () => (await previewPlacement()).scrollLeft).toBe(0);
    await expect
      .poll(async () => (await previewPlacement()).height)
      .toBeCloseTo(shortPreview.height, 1);
    await expect
      .poll(async () => (await previewPlacement()).fieldOffset)
      .toBeCloseTo(shortPreview.fieldOffset, 1);
    await expect
      .poll(async () => (await previewPlacement()).rowHeight)
      .toBeLessThan(shortPreview.rowHeight);
    await input.fill('40');
    await input.press('Enter');
    await expect.poll(() => readDraftPrimerGeometryIfReady(page)).toMatchObject({ length: 40 });
    const sequenceInput = page.getByTestId('primer-sequence-input');
    const resizedSequence = await sequenceInput.getAttribute('data-oligo-notation');
    expect(resizedSequence).not.toBeNull();
    await sequenceInput.fill('');
    await expect(
      page.getByText('Enter a primer sequence to preview', { exact: true })
    ).toBeVisible();
    await expect
      .poll(() =>
        page.getByTestId('primer-preview-box').evaluate((box) => box.getBoundingClientRect().height)
      )
      .toBeCloseTo(shortPreview.height, 1);
    await sequenceInput.fill(resizedSequence!);
    await expect.poll(() => readDraftPrimerGeometryIfReady(page)).toMatchObject({ length: 40 });
    await expect(page.getByText('Exact match to template', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Add schema field')).toHaveCount(0);
    const compactLayout = await page.getByTestId('primer-creation-form').evaluate((form) => {
      const tools = form.querySelector('[data-testid="primer-metrics"]')!;
      const bounds = tools.getBoundingClientRect();
      return {
        controlsFit: Array.from(tools.querySelectorAll('button,input')).every((control) => {
          const rect = control.getBoundingClientRect();
          return rect.left >= bounds.left && rect.right <= bounds.right;
        }),
        labelsOnLeft: Array.from(
          form.querySelectorAll('[data-testid="primer-schema-fields"] label')
        ).every((label) => {
          const control = document.getElementById((label as HTMLLabelElement).htmlFor)!;
          return label.getBoundingClientRect().right <= control.getBoundingClientRect().left;
        }),
      };
    });
    expect(compactLayout).toEqual({ controlsFit: true, labelsOnLeft: true });
    await page.getByLabel('Vendor', { exact: true }).fill('IDT');
    await expect(page.getByLabel('Vendor', { exact: true })).toHaveValue('IDT');
    await expect(page.getByLabel('Purification', { exact: true })).toHaveValue('');
  });

  test('the binding target fits the narrow preview and follows primer direction', async ({
    page,
  }) => {
    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);
    await narrowPrimerDrawer(page);
    const input = page.getByTestId('primer-length-input');
    await input.fill('40');
    await input.press('Enter');
    await expect.poll(() => readDraftPrimerGeometryIfReady(page)).toMatchObject({ length: 40 });
    const previewBounds = await page.getByTestId('primer-render-preview').evaluate((preview) => {
      const outer = preview.parentElement!.getBoundingClientRect();
      const viewer = preview.querySelector('[data-testid="sequence-viewer-1d"]')!;
      const inner = viewer.getBoundingClientRect();
      return {
        outerTop: outer.top,
        outerBottom: outer.bottom,
        outerWidth: outer.width,
        innerWidth: inner.width,
        innerTop: inner.top,
        innerBottom: inner.bottom,
        layoutHeight: Number(viewer.getAttribute('data-layout-total-height')),
        height: inner.height,
      };
    });
    expect(previewBounds.innerTop).toBeGreaterThanOrEqual(previewBounds.outerTop);
    expect(previewBounds.innerBottom).toBeLessThanOrEqual(previewBounds.outerBottom);
    expect(previewBounds.innerWidth).toBeCloseTo(previewBounds.outerWidth, 1);
    expect(previewBounds.height + 0.02).toBeGreaterThanOrEqual(previewBounds.layoutHeight);
    const target = page.getByRole('button', { name: 'Go to primer binding site on the sequence' });
    await expect(target).toHaveText('');
    await expect(target).toHaveAttribute('title', 'Go to primer binding site on the sequence');
    await target.scrollIntoViewIfNeeded();
    const targetStyle = () =>
      target.evaluate((button) => {
        const box = button.closest('[data-testid="primer-preview-box"]');
        if (!box) throw new Error('Binding target is outside the primer preview');
        const outer = box.getBoundingClientRect();
        const inner = button.getBoundingClientRect();
        const rgb = getComputedStyle(button).color.match(/\d+/g)!.map(Number);
        return {
          top: inner.top - outer.top,
          bottom: outer.bottom - inner.bottom,
          right: outer.right - inner.right,
          clickable:
            document
              .elementFromPoint(inner.left + inner.width / 2, inner.top + inner.height / 2)
              ?.closest('[data-testid="primer-goto-binding"]') === button,
          rgb,
        };
      });
    const resting = await targetStyle();
    expect(resting.top).toBeGreaterThanOrEqual(0);
    expect(resting.top).toBeLessThanOrEqual(12);
    expect(resting.right).toBeGreaterThanOrEqual(0);
    expect(resting.right).toBeLessThanOrEqual(12);
    expect(resting.clickable).toBe(true);
    expect(Math.max(...resting.rgb) - Math.min(...resting.rgb)).toBeLessThan(20);
    await target.hover();
    await expect
      .poll(async () => {
        const { rgb } = await targetStyle();
        return rgb[1] > rgb[0] && rgb[1] > rgb[2];
      })
      .toBe(true);
    await page.getByRole('button', { name: 'Reverse primer', exact: true }).click();
    await target.scrollIntoViewIfNeeded();
    const reverseTarget = await targetStyle();
    expect(reverseTarget.bottom).toBeCloseTo(resting.top, 1);
    expect(reverseTarget.top).toBeGreaterThan(12);
    expect(reverseTarget.clickable).toBe(true);
    await page.getByRole('button', { name: 'Forward primer', exact: true }).click();
    expect((await targetStyle()).top).toBeCloseTo(resting.top, 1);
    const scrollEdges = await page.getByTestId('primer-form-content').evaluate((content) => ({
      scrollRight: content.getBoundingClientRect().right,
      drawerRight: content.closest('form')!.getBoundingClientRect().right,
    }));
    expect(scrollEdges.scrollRight).toBeCloseTo(scrollEdges.drawerRight, 1);
  });

  test('binding-site navigation settles with Scroll sync on and can be repeated', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);
    const sync = page.getByTestId('webgl-sync-lock-toggle');
    if ((await sync.getAttribute('title'))?.includes('OFF')) await sync.click();
    await expect(sync).toHaveAttribute('title', /ON/);

    const binding = await readDraftPrimerGeometry(page);
    for (const away of [8000, 12000]) {
      await scrollWrapToPosition(page, away);
      await page.getByTestId('primer-goto-binding').click();

      await expect
        .poll(async () => {
          const center = await page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
                .centerBp
          );
          return center == null ? Infinity : Math.abs(center - binding.start);
        })
        .toBeLessThan(200);
      await waitForStable(
        page,
        () =>
          (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
            .centerBp
      );

      const centers: number[] = [];
      const started = Date.now();
      while (Date.now() - started < 1800) {
        if (Date.now() - started > 700) {
          const center = await page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
                .centerBp
          );
          if (center != null) centers.push(center);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      expect(centers.length).toBeGreaterThan(10);
      expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
      expect(Math.abs(centers.at(-1)! - binding.start)).toBeLessThan(200);
    }
    expect(errors).toEqual([]);
  });

  test('preview renders real dsDNA, marks a mismatch, stays stable, pulls length, shows salt fields', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);

    await expect(page.getByTestId('primer-render-preview')).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(
        async () =>
          (await page.getByTestId('primer-render-preview').getAttribute('data-reference-window'))
            ?.length ?? 0,
        { timeout: 8_000 }
      )
      .toBeGreaterThan(0);

    await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="primer-sequence-input"]'
      );
      if (!ta) throw new Error('no sequence input');
      const flipped = (ta.value[0] === 'A' ? 'C' : 'A') + ta.value.slice(1);
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )!.set!;
      setter.call(ta, flipped);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(
      page.locator('[data-testid="primer-sequence-highlight"] [data-mismatch="true"]').first()
    ).toBeVisible({ timeout: 8_000 });

    const beforeTextEdit = await readDraftPrimerGeometry(page);
    await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="primer-sequence-input"]'
      );
      if (!ta) throw new Error('no sequence input');
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )!.set!;
      setter.call(ta, `AAA${ta.value}`);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect
      .poll(() => readDraftPrimerGeometryIfReady(page), { timeout: 8_000 })
      .toMatchObject({
        start: beforeTextEdit.start - 3,
        end: beforeTextEdit.end,
        length: beforeTextEdit.length + 3,
        direction: 'forward',
      });

    const beforeLengthControl = await readDraftPrimerGeometry(page);
    await page.getByRole('button', { name: 'Increase length' }).click();
    await expect
      .poll(() => readDraftPrimerGeometryIfReady(page), { timeout: 8_000 })
      .toMatchObject({
        start: beforeLengthControl.start,
        end: beforeLengthControl.end + 1,
        length: beforeLengthControl.length + 1,
        direction: 'forward',
      });

    const control = page.locator('[data-testid="primer-length-input"]');
    await expect(control).toBeVisible();
    const boxBefore = await control.boundingBox();
    await control.fill('40');
    await control.press('Enter');

    await page
      .waitForFunction(
        () =>
          (
            document.querySelector<HTMLTextAreaElement>('[data-testid="primer-sequence-input"]')
              ?.value ?? ''
          ).trim().length >= 40,
        null,
        { timeout: 3000 }
      )
      .catch(() => undefined);
    const boxAfter = await control.boundingBox();
    expect(Math.round(boxAfter!.x)).toBe(Math.round(boxBefore!.x));

    const seqLen = await page.evaluate(
      () =>
        (
          document.querySelector<HTMLTextAreaElement>('[data-testid="primer-sequence-input"]')!
            .value || ''
        ).trim().length
    );
    expect(seqLen).toBeGreaterThan(29);

    await page.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-owczarzy').click();
    await expect(page.getByTestId('tm-owczarzy-conditions')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('tm-monovalent')).toBeVisible();
    await expect(page.getByTestId('tm-divalent')).toBeVisible();
    await expect(page.getByTestId('tm-dntp')).toBeVisible();
  });
  test('toolbar Tm readout auto-shows for a selection + its config button opens Tm settings', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openSequenceInWrap(page);
    await setHighlightedRange(page);

    await expect(page.getByTestId('selection-tm')).toBeVisible({ timeout: 10_000 });
    expect(await page.getByTestId('selection-tm').textContent()).toMatch(/\d+°C/);

    await page.getByTestId('selection-tm-settings').click();
    await expect(page.getByTestId('settings-section-primer-tm')).toBeVisible({ timeout: 10_000 });
  });

  test('switching the inline enzyme/product model actually updates the displayed Tm (real app, full wiring)', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const nebDiagnostics: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('[usePrimerTm]')) nebDiagnostics.push(message.text());
    });
    page.on('requestfailed', (request) => {
      if (request.url().includes('/external/neb/tm')) {
        nebDiagnostics.push(`${request.url()}: ${request.failure()?.errorText}`);
      }
    });
    async function waitForNebCall(prodcode: string): Promise<{ status: number; bodyText: string }> {
      const response = await page
        .waitForResponse(
          (r) => {
            if (!r.url().includes('/external/neb/tm')) return false;
            try {
              return JSON.parse(r.request().postData() ?? '{}').prodcode === prodcode;
            } catch {
              return false;
            }
          },
          { timeout: 15_000 }
        )
        .catch(async (error) => {
          const state = await page.evaluate(() => ({
            online: navigator.onLine,
            primerLength: (
              document.querySelector('[data-testid="primer-sequence-input"]') as HTMLInputElement
            )?.value.length,
            model: document
              .querySelector('[data-testid="primer-tm-model-inline"]')
              ?.getAttribute('data-value'),
            unavailable: !!document.querySelector('[data-testid="primer-tm-neb-unavailable"]'),
          }));
          throw new Error(
            `${String(error)}; NEB state: ${JSON.stringify(state)}; ${nebDiagnostics.join('; ')}`
          );
        });
      return { status: response.status(), bodyText: await response.text() };
    }

    await openSequenceInWrap(page);
    await setHighlightedRange(page);
    await openCreatePrimerForm(page);

    const tmValue = page.getByTestId('primer-tm-value');

    const unavailableIcon = page.getByTestId('primer-tm-neb-unavailable');
    const modelSelect = page.getByTestId('primer-tm-model-inline');

    await expect(tmValue).toBeVisible({ timeout: 10_000 });
    const localTmText = await tmValue.textContent();
    expect(localTmText).toMatch(/\d/);
    await expect(unavailableIcon).toHaveCount(0);

    const [q5Call] = await Promise.all([
      waitForNebCall('q5-0'),
      (async () => {
        await modelSelect.click();
        await page.getByTestId('primer-tm-model-inline-option-q5-0').click();
      })(),
    ]);
    expect(q5Call.status, `NEB q5-0 call failed: ${q5Call.bodyText}`).toBe(200);
    const q5Tm = JSON.parse(q5Call.bodyText).p1.tm as number;
    await expect.poll(() => tmValue.textContent(), { timeout: 15_000 }).not.toBe(localTmText);
    await expect(unavailableIcon).toHaveCount(0);
    const q5TmText = await tmValue.textContent();
    expect(q5TmText).not.toBe(localTmText);

    const [phusionCall] = await Promise.all([
      waitForNebCall('phusion-0'),
      (async () => {
        await modelSelect.click();
        await page.getByTestId('primer-tm-model-inline-option-phusion-0').click();
      })(),
    ]);
    expect(phusionCall.status, `NEB phusion-0 call failed: ${phusionCall.bodyText}`).toBe(200);
    const phusionTm = JSON.parse(phusionCall.bodyText).p1.tm as number;
    expect(phusionTm).not.toBeCloseTo(q5Tm, 0);
    await expect.poll(() => tmValue.textContent(), { timeout: 15_000 }).not.toBe(q5TmText);
    const phusionTmText = await tmValue.textContent();
    expect(phusionTmText).not.toBe(q5TmText);

    const [q5AgainCall] = await Promise.all([
      waitForNebCall('q5-0'),
      (async () => {
        await modelSelect.click();
        await page.getByTestId('primer-tm-model-inline-option-q5-0').click();
      })(),
    ]);
    expect(q5AgainCall.status, `NEB q5-0 (2nd) call failed: ${q5AgainCall.bodyText}`).toBe(200);
    const q5TmAgain = JSON.parse(q5AgainCall.bodyText).p1.tm as number;
    expect(q5TmAgain).toBeCloseTo(q5Tm, 6);
    await expect.poll(() => tmValue.textContent(), { timeout: 15_000 }).toBe(q5TmText);
    expect(await tmValue.textContent()).not.toBe(phusionTmText);
  });
});
