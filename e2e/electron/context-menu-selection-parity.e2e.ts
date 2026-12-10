// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import { openEditableSequenceFixture } from './fixtures/editable-sequence';
import { computeFrameTranslation } from '../../apps/desktop/src/features/sequence/six-frame-translation';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-e2e-587-context-menu-${process.pid}-${testInfo.workerIndex}`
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
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

const FIXTURE_PATH = fixturePath('linearSfgfpCds');

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };
type MenuButtonStyle = { color: string; fontWeight: string };
type MenuSnapshot = {
  selection: unknown;
  labels: string[];
  styles: Record<string, MenuButtonStyle>;
  theme: {
    fg: string;
    success: string;
    error: string;
  };
};

const DEFAULT_SELECTION: RangeSelection = { kind: 'range', start: 0, end: 220 };
const OUTSIDE_CHECK_SELECTION: RangeSelection = { kind: 'range', start: 300, end: 350 };

async function openFixture(page: Page): Promise<string> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await openEditableSequenceFixture(page, FIXTURE_PATH);
  const documentId = await page.evaluate(() => {
    return (window as unknown as DesktopTestWindow).__test.getLoadedSequences().activeDocumentId;
  });
  if (!documentId) throw new Error(`Failed to resolve sequence document for ${FIXTURE_PATH}`);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
  return documentId as string;
}

async function dismissSequenceMenu(page: Page): Promise<void> {
  const menu = page.getByTestId('sequence-context-menu');
  if (!(await menu.isVisible())) return;
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

async function seed2DSelection(
  page: Page,
  documentId: string,
  selection: RangeSelection = DEFAULT_SELECTION
): Promise<RangeSelection> {
  await dismissSequenceMenu(page);
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await page.evaluate(
    ({ path, selection }) => {
      const bridge = (window as unknown as DesktopTestWindow).__test?.sequenceSelection?.[path];
      if (typeof bridge?.setSelection !== 'function' || typeof bridge?.getSelection !== 'function')
        throw new Error(`Missing sequenceSelection test bridge for ${path}`);
      if (!(window as unknown as DesktopTestWindow).__test?.workspaceSelection?.[path])
        throw new Error(`Missing workspaceSelection test bridge for ${path}`);
      bridge.setSelection(selection);
    },
    { path: documentId, selection }
  );
  await expect
    .poll(() => currentSelection(page, documentId), { timeout: 5_000 })
    .toMatchObject(selection)
    .catch(async (error: unknown) => {
      await test.info().attach('seeded-selection-owners', {
        body: JSON.stringify(
          await page.evaluate((id) => {
            const owner = (window as unknown as DesktopTestWindow).__test;
            return {
              sequence: owner?.sequenceSelection?.[id]?.getSelection?.() ?? null,
              workspace: owner?.workspaceSelection?.[id]?.selection ?? null,
              focused: document.activeElement?.getAttribute('data-testid') ?? null,
            };
          }, documentId)
        ),
        contentType: 'application/json',
      });
      throw error;
    });
  return (await currentSelection(page, documentId)) as RangeSelection;
}

async function open2DAnnotationMenuWithSelection(
  page: Page,
  documentId: string
): Promise<{
  selection: RangeSelection;
  snapshot: MenuSnapshot;
}> {
  const attempts = [
    { x: 500, y: 50 },
    { x: 420, y: 50 },
    { x: 300, y: 50 },
    { x: 120, y: 50 },
    { x: 500, y: 45 },
    { x: 500, y: 55 },
    { x: 300, y: 45 },
    { x: 120, y: 45 },
  ];
  const failures: Array<{ position: { x: number; y: number }; snapshot: MenuSnapshot }> = [];

  for (const position of attempts) {
    const selection = await seed2DSelection(page, documentId);
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position, force: true });
    await expect
      .poll(async () => (await menuSnapshot(page, documentId)).labels.length, {
        timeout: 500,
        intervals: [50, 100],
      })
      .toBeGreaterThan(0)
      .catch(() => undefined);

    const snapshot = await menuSnapshot(page, documentId);
    if (
      snapshot.labels.includes('Copy Sequence') &&
      snapshot.labels.includes('Add Annotation') &&
      snapshot.labels.includes('Edit Annotation') &&
      snapshot.labels.includes('Delete Annotation')
    ) {
      return { selection, snapshot };
    }
    failures.push({ position, snapshot });
  }

  throw new Error(`Could not open combined 2D annotation menu: ${JSON.stringify(failures)}`);
}

async function openWebglMenuInsideSelection(
  page: Page,
  documentId: string
): Promise<{
  selection: RangeSelection;
  snapshot: MenuSnapshot;
}> {
  const attempts = [
    { menu: { x: 80, y: 60 } },
    { menu: { x: 120, y: 60 } },
    { menu: { x: 180, y: 60 } },
  ];
  const failures: Array<{
    attempt: (typeof attempts)[number];
    selection: unknown;
    snapshot: MenuSnapshot;
  }> = [];

  for (const attempt of attempts) {
    await seed2DSelection(page, documentId);
    const minimap = page.getByTestId('sequence-minimap');
    await expect(minimap).toBeVisible({ timeout: 10_000 });
    const selection = await currentSelection(page, documentId);
    if (
      !selection ||
      typeof selection !== 'object' ||
      !('kind' in selection) ||
      selection.kind !== 'range'
    ) {
      failures.push({ attempt, selection, snapshot: await menuSnapshot(page, documentId) });
      continue;
    }

    await minimap.click({ button: 'right', position: attempt.menu, force: true });
    await expect
      .poll(async () => (await menuSnapshot(page, documentId)).labels.length, {
        timeout: 500,
        intervals: [50, 100],
      })
      .toBeGreaterThan(0)
      .catch(() => undefined);

    const snapshot = await menuSnapshot(page, documentId);
    if (snapshot.labels.includes('Copy Sequence')) {
      const hit = await page.evaluate(({ x, y }) => {
        const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
        const state = (window as unknown as DesktopTestWindow).__webglState;
        const bounds = document
          .querySelector('[data-testid="sequence-minimap"]')!
          .getBoundingClientRect();
        const localX = (x * state.width) / bounds.width;
        const localY = (y * state.height) / bounds.height;
        return {
          codon: renderer.hitTestCodon?.(localX, localY) ?? null,
          orf: renderer.hitTestOrf?.(localX, localY) ?? null,
          overlay: renderer
            .getOverlayRegistry()
            .hitTestAll(localX, localY, renderer.getCurrentPathMapper(), state),
        };
      }, attempt.menu);
      expect(hit).toEqual({ codon: null, orf: null, overlay: null });
      return { selection: selection as RangeSelection, snapshot };
    }
    failures.push({ attempt, selection, snapshot });
  }

  throw new Error(`Could not open full WebGL selection menu: ${JSON.stringify(failures)}`);
}

async function currentSelection(page: Page, documentId: string): Promise<unknown> {
  return page.evaluate((id) => {
    const bridge = (window as unknown as DesktopTestWindow).__test?.workspaceSelection?.[id];
    if (!bridge) throw new Error(`Missing workspaceSelection test bridge for ${id}`);
    return bridge.selection;
  }, documentId);
}

async function menuSnapshot(page: Page, documentId: string): Promise<MenuSnapshot> {
  return page.evaluate((id) => {
    const bridge = (window as unknown as DesktopTestWindow).__test?.workspaceSelection?.[id];
    if (!bridge) throw new Error(`Missing workspaceSelection test bridge for ${id}`);
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    const colorProbe = document.createElement('span');
    colorProbe.style.display = 'none';
    document.body.appendChild(colorProbe);
    const resolveColor = (color: string) => {
      colorProbe.style.color = color;
      return getComputedStyle(colorProbe).color;
    };
    const styles: Record<string, MenuButtonStyle> = {};
    const labels = menus.flatMap((el) =>
      Array.from(el.querySelectorAll('button')).map((button) => {
        const clone = button.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll('[data-testid="sequence-context-menu-shortcut"]')
          .forEach((n) => n.remove());
        const label = clone.textContent?.trim() ?? '';
        const labelStyle = getComputedStyle(
          button.querySelector('.wp-menu-row-label > span > span:first-child') ?? button
        );
        styles[label] = {
          color: labelStyle.color,
          fontWeight: labelStyle.fontWeight,
        };
        return label;
      })
    );
    const theme = {
      fg: resolveColor('hsl(var(--color-fg))'),
      success: resolveColor('hsl(var(--color-success))'),
      error: resolveColor('hsl(var(--color-error))'),
    };
    colorProbe.remove();
    return {
      selection: bridge.selection,
      labels,
      styles,
      theme,
    };
  }, documentId);
}

function expectFullSelectionMenu(
  snapshot: MenuSnapshot,
  expected: RangeSelection,
  hasStructureTarget: boolean
): void {
  expect(snapshot.selection).toMatchObject({
    kind: 'range',
    start: expected.start,
    end: expected.end,
  });
  expect(snapshot.labels[0]).toBe('Copy Sequence');
  expect(snapshot.labels[1]).toBe('Copy Sequence (Reverse Complement)');
  expect(snapshot.labels[2]).toBe('Copy Translation');
  expect(snapshot.labels[3]).toMatch(/^Copy CDS Translation/);
  expect(snapshot.labels).toEqual(
    expect.arrayContaining([
      'Add Annotation',
      'Create Forward Primer →',
      'Create Reverse Primer ←',
      'Copy Sequence',
      'Copy Sequence (Reverse Complement)',
    ])
  );
  expect(snapshot.labels.some((label) => label.startsWith('Copy CDS Translation'))).toBe(true);
  expect(snapshot.labels.some((label) => label.startsWith('View Structure'))).toBe(
    hasStructureTarget
  );
}

async function captureClipboardWrites(page: Page): Promise<void> {
  await page.evaluate(() => {
    const clipboard = navigator.clipboard;
    const originalWriteText = clipboard?.writeText?.bind(clipboard);
    (window as unknown as DesktopTestWindow).__testClipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        ...clipboard,
        writeText: async (text: string) => {
          (window as unknown as DesktopTestWindow).__testClipboardWrites.push(text);
          if (originalWriteText) {
            await originalWriteText(text).catch(() => undefined);
          }
        },
      },
    });
  });
}

async function latestClipboardWrite(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const writes = (window as unknown as DesktopTestWindow).__testClipboardWrites as
      | string[]
      | undefined;
    return writes?.[writes.length - 1] ?? null;
  });
}

function expectSelectionActionStyles(snapshot: MenuSnapshot): void {
  for (const label of ['Attach Primers']) {
    expect(snapshot.styles[label]?.color, `${label} should use neutral action color`).toBe(
      snapshot.theme.fg
    );
  }
  for (const label of ['Create Forward Primer →', 'Create Reverse Primer ←', 'Add Annotation']) {
    expect(snapshot.styles[label]?.color, `${label} should use creation action color`).toBe(
      snapshot.theme.success
    );
    expect(snapshot.styles[label]?.fontWeight, `${label} should use creation weight`).toBe('600');
  }
}

function expectCombinedAnnotationMenu(snapshot: MenuSnapshot, expected: RangeSelection): void {
  expectFullSelectionMenu(snapshot, expected, true);
  expect(snapshot.labels).toEqual(
    expect.arrayContaining(['Add Annotation', 'Edit Annotation', 'Delete Annotation'])
  );
  const addIndex = snapshot.labels.indexOf('Add Annotation');
  expect(snapshot.labels.slice(addIndex, addIndex + 3)).toEqual([
    'Add Annotation',
    'Edit Annotation',
    'Delete Annotation',
  ]);
  for (const label of ['Add Annotation', 'Edit Annotation']) {
    expect(snapshot.styles[label]?.color, `${label} should use creation action color`).toBe(
      snapshot.theme.success
    );
    expect(snapshot.styles[label]?.fontWeight, `${label} should use creation weight`).toBe('600');
  }
  expect(snapshot.styles['Delete Annotation']?.color).toBe(snapshot.theme.error);
}

function expectReducedCdsMenu(snapshot: MenuSnapshot, original: RangeSelection): void {
  expect(snapshot.labels).not.toContain('Copy Sequence');
  expect(snapshot.labels).not.toContain('Copy Sequence (Reverse Complement)');
  expect(snapshot.labels.some((label) => label.startsWith('Copy CDS Translation'))).toBe(true);
  expect(snapshot.labels.some((label) => label.startsWith('View Structure'))).toBe(true);
  expect(snapshot.selection).not.toMatchObject({
    kind: 'range',
    start: original.start,
    end: original.end,
  });
}

test.describe('sequence context menu selection parity', () => {
  test('blank canvas and WebGL targets omit Structure while a CDS retains it', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const documentId = await openFixture(page);
    await seed2DSelection(page, documentId);
    for (const surface of ['sequence-canvas-interactive', 'sequence-minimap']) {
      await page.getByTestId(surface).click({ button: 'right', position: { x: 4, y: 4 } });
      await expect(page.getByTestId('sequence-context-menu')).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /^View Structure/ })).toHaveCount(0);
      await dismissSequenceMenu(page);
    }
    await open2DAnnotationMenuWithSelection(page, documentId);
    await expect(page.getByRole('menuitem', { name: /^View Structure/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('Wrap and WebGL preserve the full selection menu only for inside-range right-clicks', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const documentId = await openFixture(page);

    const twoDSelection = await seed2DSelection(page, documentId);
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position: { x: 120, y: 60 }, force: true });
    await expect
      .poll(() => menuSnapshot(page, documentId), { timeout: 5_000 })
      .toMatchObject({
        labels: expect.arrayContaining(['Copy Sequence']),
      });
    const twoDMenu = await menuSnapshot(page, documentId);
    expectFullSelectionMenu(twoDMenu, twoDSelection, true);
    expectSelectionActionStyles(twoDMenu);

    await captureClipboardWrites(page);
    await page.getByRole('menuitem', { name: 'Copy Translation' }).click();
    await expect(page.getByTestId('copy-translation-dialog')).toBeVisible();
    const selectedDna = await page.evaluate(
      ({ path, selection }) => {
        const sequence = (window as unknown as DesktopTestWindow).__test.getSequenceStore()
          .sequences[path]?.sequence;
        if (!sequence) throw new Error(`Missing sequence for ${path}`);
        return sequence.slice(selection.start, selection.end + 1);
      },
      { path: documentId, selection: twoDSelection }
    );
    await page.getByTestId('translation-frame-forward-1').click();
    expect(await latestClipboardWrite(page)).toBe(
      computeFrameTranslation(selectedDna, 'forward', 1).aminoAcids
    );
    await expect(page.getByTestId('copy-translation-dialog')).toBeHidden();

    const twoDAnnotation = await open2DAnnotationMenuWithSelection(page, documentId);
    expectCombinedAnnotationMenu(twoDAnnotation.snapshot, twoDAnnotation.selection);

    const webgl = await openWebglMenuInsideSelection(page, documentId);
    expectFullSelectionMenu(webgl.snapshot, webgl.selection, false);

    await page.getByRole('menuitem', { name: 'Copy Translation' }).click();
    await expect(page.getByTestId('copy-translation-dialog')).toBeVisible();
    await page.getByTestId('copy-translation-dialog-close').click();
    await expect(page.getByTestId('copy-translation-dialog')).toBeHidden();

    const outside2DSelection = await seed2DSelection(page, documentId, OUTSIDE_CHECK_SELECTION);
    let outside2DPosition: { x: number; y: number } | null = null;
    await expect
      .poll(async () => {
        outside2DPosition = await page
          .getByTestId('sequence-canvas-interactive')
          .evaluate((element, selection) => {
            const rect = element.getBoundingClientRect();
            const diagnostics = (window as unknown as DesktopTestWindow)
              .__sequenceViewerDiagnostics;
            for (let y = 8; y < rect.height; y += 4) {
              for (let x = 8; x < rect.width; x += 4) {
                const clientX = rect.left + x;
                const clientY = rect.top + y;
                if (document.elementFromPoint(clientX, clientY) !== element) continue;
                const hit = diagnostics?.hitTargetAt?.(clientX, clientY);
                if (
                  hit?.type === 'codon' &&
                  (hit.end < selection.start || hit.start > selection.end)
                )
                  return { x, y };
              }
            }
            return null;
          }, outside2DSelection);
        return outside2DPosition;
      })
      .not.toBeNull();
    const outsideHit = await page
      .getByTestId('sequence-canvas-interactive')
      .evaluate((element, point) => {
        const rect = element.getBoundingClientRect();
        const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
        const geometry = diagnostics?.layoutGeometry?.();
        return {
          point,
          hit: diagnostics?.hitTargetAt?.(rect.left + point.x, rect.top + point.y),
          anchor: diagnostics?.viewportAnchor?.(),
          config: geometry?.config,
          rows: geometry?.rows?.map((row: any) => ({
            lineIndex: row.lineIndex,
            startPos: row.startPos,
            endPos: row.endPos,
            y: row.y,
            tracks: row.tracks,
            paintedTracks: row.paintedTracks,
            cds: row.cds?.map((cds: any) => ({ name: cds.name, start: cds.start, end: cds.end })),
          })),
        };
      }, outside2DPosition);
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position: outside2DPosition!, force: true });
    await expect(page.getByTestId('sequence-context-menu')).toBeVisible();
    await expect
      .poll(() => menuSnapshot(page, documentId), { timeout: 5_000 })
      .toMatchObject({
        labels: expect.not.arrayContaining(['Copy Sequence']),
      });
    await test.info().attach('outside-selection-hit', {
      body: JSON.stringify({ ...outsideHit, menu: await menuSnapshot(page, documentId) }),
      contentType: 'application/json',
    });
    expectReducedCdsMenu(await menuSnapshot(page, documentId), outside2DSelection);
  });
});
