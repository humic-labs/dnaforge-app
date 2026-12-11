import { withPuc19Tab } from './helpers/sequence-fixtures';
import { test, expect, type Page } from './scenario-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const MOCK_PATH = '/workspace/sequence-canvas-zoom-cap-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:canvas-zoom-cap-puc19';

async function openPuc19(
  page: Page,
  applyScenario: (scenario: AppScenario) => Promise<void>
): Promise<void> {
  await applyScenario(withPuc19Tab({}, DOCUMENT_ID, MOCK_PATH));
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 10000 });
}

test.describe('sequence canvas zoom — never above 120%', () => {
  test('the zoom slider bound is 120, not 200', async ({ desktopPage, applyScenario }) => {
    await openPuc19(desktopPage, applyScenario);

    const slider = desktopPage.locator('[data-testid="sequence-pane-zoom-slider"]');
    await expect(slider).toHaveAttribute('max', '120');
  });

  test('repeatedly clicking zoom-in never exceeds 120%, and the button disables at the cap', async ({
    desktopPage,
    applyScenario,
  }) => {
    await openPuc19(desktopPage, applyScenario);

    const zoomIn = desktopPage.locator('[data-testid="toolbar-zoom-in"]');
    const display = desktopPage.locator('[data-testid="sequence-pane-zoom-display"]');

    for (let i = 0; i < 40; i++) {
      if (await zoomIn.isDisabled()) break;
      await zoomIn.click();
    }

    await expect(display).toHaveText('120%');
    await expect(zoomIn).toBeDisabled();

    const slider = desktopPage.locator('[data-testid="sequence-pane-zoom-slider"]');
    await expect(slider).toHaveValue('120');
  });

  test('the slider cannot be dragged past 120%', async ({ desktopPage, applyScenario }) => {
    await openPuc19(desktopPage, applyScenario);

    const slider = desktopPage.locator('[data-testid="sequence-pane-zoom-slider"]');
    await slider.evaluate((el: HTMLInputElement) => {
      el.value = '200';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await expect(slider).toHaveValue('120');
    await expect(desktopPage.locator('[data-testid="sequence-pane-zoom-display"]')).toHaveText(
      '120%'
    );
  });
});
