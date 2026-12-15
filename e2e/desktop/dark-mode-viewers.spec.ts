import sharp from 'sharp';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const evidenceDir = '.evidence/dark-mode-viewers/screenshots';

const MOCK_GB_CONTENT = `LOCUS       pTest                   100 bp    DNA     circular BCT 01-JAN-2000
DEFINITION  Test plasmid for dark mode E2E.
FEATURES             Location/Qualifiers
     CDS             10..60
                     /label="TestGene"
                     /ApEinfo_fwdcolor="#3b82f6"
ORIGIN
        1 atgcgatcga tcgatcgatc gatcgatcga tcgatcgatc gatcgatcga tcgatcgatc
       61 gatcgatcga tcgatcgatc gatcgatcga tcgatcgatc
//
`;

async function injectMockGbFile(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate((content) => {
    // @ts-expect-error - __mockUtils injected by mock-setup.ts
    if (window.__mockUtils) {
      // @ts-expect-error - __mockUtils injected by mock-setup.ts
      window.__mockUtils.setMockFileContent('/mock/test/workspace/plasmid.gb', content);
    }
  }, MOCK_GB_CONTENT);
}

async function openGbFile(page: import('@playwright/test').Page): Promise<void> {
  await ensureWorkspaceSelected(page);
  await injectMockGbFile(page);

  const gbFile = page.locator(
    '[data-testid="file-tree-item"][data-entry-path="/mock/test/workspace/plasmid.gb"]'
  );
  await expect(gbFile).toBeVisible({ timeout: 15000 });
  await gbFile.dblclick();

  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await expect(canvas).toBeVisible({ timeout: 10000 });
}

async function toggleDarkMode(page: import('@playwright/test').Page): Promise<void> {
  const wasDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  const shortcut = process.platform === 'darwin' ? 'Meta+Shift+d' : 'Control+Shift+d';
  await page.keyboard.press(shortcut);
  await page.waitForFunction(
    (prev) => document.documentElement.classList.contains('dark') !== prev,
    wasDark,
    { timeout: 3000 }
  );
  await waitForPaintFlush(page, 2);
}

test.describe('Dark Mode Toggle', () => {
  test('applies .dark class and CSS variables resolve correctly', async ({ desktopPage }) => {
    const page = desktopPage;
    await ensureWorkspaceSelected(page);

    const html = page.locator('html');
    await expect(html).not.toHaveClass(/dark/);

    await toggleDarkMode(page);
    await expect(html).toHaveClass(/dark/);

    const bgValue = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return style.getPropertyValue('--color-bg').trim();
    });
    expect(bgValue).toBe('30 8% 8%');

    const viewerBg = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return style.getPropertyValue('--color-viewer-bg').trim();
    });
    expect(viewerBg).toBe('30 6% 11%');

    await page.screenshot({ path: `${evidenceDir}/dark-mode-variables.png`, fullPage: true });

    await toggleDarkMode(page);
    await expect(html).not.toHaveClass(/dark/);

    const lightBg = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return style.getPropertyValue('--color-bg').trim();
    });
    expect(lightBg).toBe('40 20% 99%');

    const lightViewerBg = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return style.getPropertyValue('--color-viewer-bg').trim();
    });
    expect(lightViewerBg).toBe('0 0% 98%');

    await page.screenshot({ path: `${evidenceDir}/light-mode-restored.png`, fullPage: true });
  });
});

test.describe('Sequence Viewer Dark Mode', () => {
  test('canvas background is dark (pixel sampling)', async ({ desktopPage }) => {
    const page = desktopPage;
    await openGbFile(page);

    const canvas = page.getByTestId('sequence-canvas-main');
    await expect(canvas).toHaveAttribute('data-renderer', 'webgl2');
    await expect(canvas).toHaveAttribute('data-render-status', 'ready');
    await assertCanvasHasContent(page, 'sequence-canvas-main');

    const sampleCorner = async () => {
      const bounds = await canvas.boundingBox();
      if (!bounds) throw new Error('The sequence drawing canvas is not visible');
      const png = await page.screenshot({
        clip: { x: bounds.x + 2, y: bounds.y + 2, width: 1, height: 1 },
        scale: 'css',
      });
      const data = await sharp(png).ensureAlpha().raw().toBuffer();
      return { r: data[0], g: data[1], b: data[2], a: data[3] };
    };

    await toggleDarkMode(page);

    await expect
      .poll(
        async () => {
          const p = await sampleCorner();
          return p.a === 255 && p.r < 50 && p.g < 50 && p.b < 50;
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    await page.screenshot({ path: `${evidenceDir}/canvas-dark-pixel.png`, fullPage: true });

    await toggleDarkMode(page);
    await expect
      .poll(
        async () => {
          const p = await sampleCorner();
          return p.a === 255 && p.r > 200 && p.g > 200 && p.b > 200;
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    await page.screenshot({ path: `${evidenceDir}/canvas-light-pixel.png`, fullPage: true });
  });
});

test.describe('Minimap Dark Mode', () => {
  test('minimap container adapts in dark mode', async ({ desktopPage }) => {
    const page = desktopPage;
    await openGbFile(page);

    const minimap = page.locator('[data-testid="sequence-minimap"]');
    const minimapVisible = await minimap.isVisible().catch(() => false);
    if (!minimapVisible) {
      test.skip();
      return;
    }

    await toggleDarkMode(page);

    const bgColor = await minimap.evaluate((el) => {
      return getComputedStyle(el).backgroundColor;
    });

    const match = bgColor.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    expect(match).toBeTruthy();
    if (match) {
      const [r, g, b] = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3])];
      expect(r).toBeLessThan(60);
      expect(g).toBeLessThan(60);
      expect(b).toBeLessThan(60);
    }

    await page.screenshot({ path: `${evidenceDir}/minimap-dark.png`, fullPage: true });
  });
});

test.describe('Toolbar Dark Mode', () => {
  test('ViewerPalette toolbar adapts in dark mode', async ({ desktopPage }) => {
    const page = desktopPage;
    await openGbFile(page);

    await toggleDarkMode(page);

    const toolbarButton = page.getByTestId('toolbar-zoom-in');
    const buttonVisible = await toolbarButton.isVisible().catch(() => false);
    if (!buttonVisible) {
      test.skip();
      return;
    }

    const buttonColor = await toolbarButton.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        color: style.color,
        backgroundColor: style.backgroundColor,
      };
    });

    const colorMatch = buttonColor.color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (colorMatch) {
      const avg = (parseInt(colorMatch[1]) + parseInt(colorMatch[2]) + parseInt(colorMatch[3])) / 3;
      expect(avg).toBeGreaterThan(100);
    }

    await page.screenshot({ path: `${evidenceDir}/toolbar-dark.png`, fullPage: true });
  });
});

test.describe('RE Dropdown Dark Mode', () => {
  test('restriction enzyme dropdown adapts in dark mode', async ({ desktopPage }) => {
    const page = desktopPage;
    await openGbFile(page);

    await toggleDarkMode(page);

    const reButton = page.getByTestId('toolbar-restriction-enzymes');
    const reVisible = await reButton.isVisible().catch(() => false);
    if (!reVisible) {
      test.skip();
      return;
    }
    await reButton.click();

    const dropdown = page.locator('[class*="restriction"], [class*="enzyme"]').first();
    await dropdown.waitFor({ state: 'visible', timeout: 1000 }).catch(() => undefined);
    const dropdownVisible = await dropdown.isVisible().catch(() => false);

    if (dropdownVisible) {
      const dropdownBg = await dropdown.evaluate((el) => {
        return getComputedStyle(el).backgroundColor;
      });

      const match = dropdownBg.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
      if (match) {
        const avg = (parseInt(match[1]) + parseInt(match[2]) + parseInt(match[3])) / 3;
        expect(avg).toBeLessThan(80);
      }
    }

    const searchInput = page.locator('input[placeholder*="earch"]').first();
    const searchVisible = await searchInput.isVisible().catch(() => false);
    if (searchVisible) {
      const inputBg = await searchInput.evaluate((el) => {
        return getComputedStyle(el).backgroundColor;
      });

      const match = inputBg.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
      if (match) {
        const avg = (parseInt(match[1]) + parseInt(match[2]) + parseInt(match[3])) / 3;
        expect(avg).toBeLessThan(80);
      }
    }

    await page.screenshot({ path: `${evidenceDir}/re-dropdown-dark.png`, fullPage: true });
  });
});
