// @electron-lane linux
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';

async function controlInventory(page: Page) {
  return page.getByTestId('design-drawer').evaluate((drawer) => {
    const buttons = [...drawer.querySelectorAll('button')].filter((button) => {
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(button).visibility !== 'hidden';
    });
    return buttons.map((button) => ({
      testId: button.dataset.testid ?? '',
      label: button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '',
      text: button.textContent?.trim() ?? '',
      title: button.title,
      disabled: button.disabled,
      inViewport: (() => {
        const rect = button.getBoundingClientRect();
        const clip = (
          button.closest('[data-testid="assembly-panel-scroll"]') ?? drawer
        ).getBoundingClientRect();
        return (
          rect.top >= Math.max(0, clip.top) &&
          rect.left >= Math.max(0, clip.left) &&
          rect.bottom <= Math.min(innerHeight, clip.bottom) &&
          rect.right <= Math.min(innerWidth, clip.right)
        );
      })(),
    }));
  });
}
async function assertAssemblyActions(
  page: Page,
  phase: 'empty' | 'two-part' | 'drafted' | 'method-switch'
) {
  const drawer = page.getByTestId('design-drawer');
  await expect(drawer.getByTestId('assembly-method-select')).toHaveCount(1);
  await expect(drawer.getByTestId('draft-assembly-button')).toHaveCount(phase === 'empty' ? 0 : 1);
  if (phase === 'empty' || phase === 'two-part')
    await expect(drawer.getByTestId('clear-assembly-draft-button')).toHaveCount(0);
  if (phase === 'drafted') {
    await expect(drawer.getByTestId('draft-assembly-button')).toHaveText('Update');
    await expect(drawer.getByTestId('clear-assembly-draft-button')).toHaveCount(1);
  }
  const buttons = await controlInventory(page);
  expect(
    buttons.filter((button) => /^(?:Draft|Update)(?: assembly)?$/i.test(button.text))
  ).toHaveLength(phase === 'empty' ? 0 : 1);
  expect(buttons.filter((button) => /^Clear draft$/i.test(button.text)).length).toBeLessThanOrEqual(
    1
  );
  return { phase, buttons };
}
async function pastePart(page: Page, sequence: string) {
  await page.evaluate((text) => window.electronAPI.clipboard.writeText(text), sequence);
  await page.keyboard.press('Control+V');
}

test('first-time method and Draft controls follow actual part entry without hidden auto-scroll', async ({
  page,
  workspace,
}, testInfo) => {
  await page.evaluate(async (workspaceRoot) => {
    const bridge = window.__test;
    if (!bridge) throw new Error('Native artifact factory bridge unavailable');
    await bridge.createAssemblyArtifact({
      workspaceRoot,
      parentPath: workspaceRoot,
      artifactTitle: 'First-time assembly',
      artifactFileName: 'First-time assembly.wpdesign.json',
    });
  }, workspace.dir);
  await expect(page.getByRole('tab', { name: /First-time assembly/ })).toBeVisible();
  const toggle = page.getByTestId('assembly-drawer-toggle');
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  const drawer = page.getByTestId('design-drawer');
  const parts = drawer.getByTestId('assembly-drawer-step-body-parts');
  await expect(parts.getByText('Cloning method', { exact: true })).toBeVisible();
  await parts.getByTestId('assembly-method-select').click();
  await expect(page.getByTestId('assembly-method-option-gibson')).toBeVisible();
  await expect(page.getByTestId('assembly-method-option-goldengate')).toBeVisible();
  await page.getByTestId('assembly-method-option-goldengate').click();
  await expect(parts.getByTestId('assembly-method-select')).toHaveText('GoldenGate');
  await parts.getByTestId('assembly-method-select').click();
  await page.getByTestId('assembly-method-option-gibson').click();
  await expect(parts.getByTestId('assembly-method-select')).toHaveText('Gibson');
  const inventory = [await assertAssemblyActions(page, 'empty')];
  await parts.getByTestId('assembly-add-blank-part-empty').click();
  await pastePart(page, 'ATGCGTACGTAGCTAGCTAGATGCGTACGATCGTACGATC'.repeat(6));
  await expect(parts.getByTestId('assembly-part-card')).toHaveCount(1);
  await expect(parts.getByTestId('assembly-part-card')).not.toContainText('Empty part');
  await parts.getByRole('button', { name: 'Create new part', exact: true }).last().click();
  await pastePart(page, 'GCTAGCATGCATCGATGACGCTAGTACGATCGTGCATGCA'.repeat(6));
  await expect(parts.getByTestId('assembly-part-card')).toHaveCount(2);
  await expect(parts.getByTestId('assembly-part-card').last()).not.toContainText('Empty part');
  inventory.push(await assertAssemblyActions(page, 'two-part'));
  const geometry = await drawer.getByTestId('assembly-panel-scroll').evaluate((scroll) => {
    const last = scroll.querySelectorAll<HTMLElement>('[data-testid="assembly-part-card"]');
    const part = last.item(last.length - 1);
    const draft = scroll.querySelector<HTMLElement>('[data-testid="draft-assembly-button"]');
    if (!part || !draft) throw new Error('Last real part or Draft action is absent');
    const partRect = part.getBoundingClientRect(),
      actionRect = draft.getBoundingClientRect(),
      clip = scroll.getBoundingClientRect();
    return {
      part: { top: partRect.top, bottom: partRect.bottom },
      action: {
        top: actionRect.top,
        bottom: actionRect.bottom,
        left: actionRect.left,
        right: actionRect.right,
      },
      clip: {
        top: Math.max(0, clip.top),
        bottom: Math.min(innerHeight, clip.bottom),
        left: Math.max(0, clip.left),
        right: Math.min(innerWidth, clip.right),
      },
      viewport: { width: innerWidth, height: innerHeight },
      followsLastPart: !!(part.compareDocumentPosition(draft) & Node.DOCUMENT_POSITION_FOLLOWING),
      scrollTop: scroll.scrollTop,
    };
  });
  await testInfo.attach('before-draft-viewport.json', {
    body: JSON.stringify(geometry),
    contentType: 'application/json',
  });
  expect(geometry.followsLastPart).toBe(true);
  expect(geometry.action.top).toBeGreaterThanOrEqual(geometry.part.bottom);
  expect(geometry.action.top).toBeGreaterThanOrEqual(geometry.clip.top);
  expect(geometry.action.bottom).toBeLessThanOrEqual(geometry.clip.bottom);
  expect(geometry.action.left).toBeGreaterThanOrEqual(geometry.clip.left);
  expect(geometry.action.right).toBeLessThanOrEqual(geometry.clip.right);
  const draft = drawer.getByTestId('draft-assembly-button');
  await expect(draft).toBeInViewport({ ratio: 1 });
  await expect(draft).toBeEnabled();
  await draft.click();
  inventory.push(await assertAssemblyActions(page, 'drafted'));
  await parts.getByTestId('assembly-method-select').click();
  await page.getByTestId('assembly-method-option-nebuilder').click();
  await expect(parts.getByTestId('assembly-method-select')).toHaveText('NEBuilder');
  inventory.push(await assertAssemblyActions(page, 'method-switch'));
  await testInfo.attach('assembly-action-inventory.json', {
    body: JSON.stringify({
      scope: 'known assembly-level intents; unnamed historical duplicate is not identified',
      inventory,
    }),
    contentType: 'application/json',
  });
});
