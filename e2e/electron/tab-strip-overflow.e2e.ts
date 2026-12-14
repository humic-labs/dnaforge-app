// @electron-lane linux
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';

test('tab strip stays one row without scrollbars while crowded tabs remain reachable', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const paths = Array.from({ length: 30 }, (_, index) => {
    const path = join(workspace.dir, `Document ${index + 1}.txt`);
    writeFileSync(path, `Saved document ${index + 1}\n`);
    return path;
  });
  const ids = await page.evaluate((paths) => {
    const store = (
      window as unknown as {
        __canvasStore: {
          getState: () => {
            reset: () => void;
            openTab: (panel: string, tab: unknown) => string;
          };
        };
      }
    ).__canvasStore.getState();
    store.reset();
    return paths.map((path, index) =>
      store.openTab('main', {
        type: 'text',
        entityId: path,
        label: `Document ${index + 1}`,
      })
    );
  }, paths);
  const bar = page.getByTestId('tabbar-main');
  const strip = bar.locator(':scope > div').first();
  const readLayout = () =>
    strip.evaluate((element) => {
      const style = getComputedStyle(element);
      const scrollbar = getComputedStyle(element, '::-webkit-scrollbar');
      return {
        height: element.getBoundingClientRect().height,
        overflowY: style.overflowY,
        scrollbarWidth: style.scrollbarWidth,
        scrollbarDisplay: scrollbar.display,
        verticalOverflow: element.scrollHeight - element.clientHeight,
        horizontalOverflow: element.scrollWidth - element.clientWidth,
      };
    });

  await expect(page.locator('[role="tab"][data-tab-id]')).toHaveCount(30);
  await test.info().attach('crowded-tabs', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(
      (value) => document.documentElement.classList.toggle('dark', value === 'dark'),
      theme
    );
    const layout = await readLayout();
    expect(layout.height).toBe(36);
    expect(layout.overflowY).toBe('hidden');
    expect(layout.scrollbarWidth).toBe('none');
    expect(layout.scrollbarDisplay).toBe('none');
    expect(layout.verticalOverflow).toBe(0);
    expect(layout.horizontalOverflow).toBeGreaterThan(0);
  }

  await strip.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await page.getByTestId(`tab-${ids[0]}`).click();
  await expect(page.getByTestId(`tab-${ids[0]}`)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(page.getByTestId(`tab-${ids.at(-1)}`)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => strip.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await strip.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await page.getByTestId(`tab-${ids.at(-1)}`).click();
  await expect(page.getByTestId(`tab-${ids.at(-1)}`)).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId(`tab-close-${ids.at(-1)}`).click();
  await expect(page.locator('[role="tab"][data-tab-id]')).toHaveCount(29);
  const layout = await readLayout();
  expect(layout.height).toBe(36);
  expect(layout.verticalOverflow).toBe(0);
  expect(errors).toEqual([]);
  await test.info().attach('tab-strip-layout', {
    body: JSON.stringify(layout),
    contentType: 'application/json',
  });
  await test.info().attach('tabs-after-close', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
