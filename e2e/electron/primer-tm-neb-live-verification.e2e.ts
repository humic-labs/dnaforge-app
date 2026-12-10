// @electron-lane linux
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import type { Page } from '@playwright/test';
import {
  scrollWrapToPosition,
  wrapNucleotidePoint,
  wrapNucleotidePoints,
} from '../helpers/wrap-viewer';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };

async function currentSelection(page: Page): Promise<RangeSelection | null> {
  return page.evaluate(() => {
    const selections = (window as unknown as DesktopTestWindow).__test?.workspaceSelection ?? {};
    const path = Object.keys(selections)[0];
    return path ? (selections[path]?.selection ?? null) : null;
  });
}

async function dragSelectVisibleCanvasRange(
  page: Page
): Promise<{ point: { x: number; y: number } }> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await scrollWrapToPosition(page, 1020);
  const [from, to] = await wrapNucleotidePoints(page, [1000, 1040]);
  await canvas.dragTo(canvas, { sourcePosition: from, targetPosition: to });
  await expect
    .poll(() => currentSelection(page))
    .toMatchObject({ kind: 'range', start: 999, end: 1039 });
  return { point: await wrapNucleotidePoint(page, 1020) };
}

async function contextMenuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
      const style = getComputedStyle(element);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((menu) =>
      Array.from(menu.querySelectorAll('button')).map((button) => button.textContent?.trim() ?? '')
    );
  });
}

async function clickCreateForwardPrimer(page: Page): Promise<void> {
  await page.getByRole('menuitem', { name: 'Create Forward Primer →', exact: true }).click();
}

test.describe('NEB Tm — real capability grant, real network round-trip', () => {
  test('@tripwire switching NEB product codes resolves to distinct, verified NEB values (not the capability_denied fallback)', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
    });
    await page.setViewportSize({ width: 1024, height: 768 });

    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await expect(canvas).toBeVisible({ timeout: 15_000 });

    const { point } = await dragSelectVisibleCanvasRange(page);
    await canvas.click({ button: 'right', position: point, force: true });
    await expect
      .poll(() => contextMenuLabels(page), { timeout: 5_000 })
      .toEqual(expect.arrayContaining(['Create Forward Primer →']));
    await clickCreateForwardPrimer(page);
    await expect(page.getByTestId('primer-creation-form')).toBeVisible({ timeout: 10_000 });

    const FIXTURE_SEQ = 'GACCATGATTACGCCAAGCTT';
    const sequenceInput = page.getByTestId('primer-sequence-input');
    await sequenceInput.fill(FIXTURE_SEQ);
    await expect(sequenceInput).toHaveValue(FIXTURE_SEQ);

    const tmValue = page.getByTestId('primer-tm-value');
    await expect(tmValue).toBeVisible();
    const localEstimate = await tmValue.textContent();

    const rawFetch = await page.evaluate(async () => {
      const api = (window as unknown as DesktopTestWindow).electronAPI!;
      const baseUrl = await api.config.getApiUrl();
      const resp = await fetch(`${baseUrl}/external/neb/tm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seq1: 'GACCATGATTACGCCAAGCTT',
          prodcode: 'q5-0',
          conc_nm: 500,
          granted_capabilities: ['external-compute:tm'],
        }),
      });
      return { status: resp.status, body: await resp.json().catch(() => null) };
    });
    expect(rawFetch.status, JSON.stringify(rawFetch.body)).toBe(200);
    expect(rawFetch.body?.p1?.tm).toEqual(expect.any(Number));

    await page.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-q5-0').click();
    await expect.poll(() => tmValue.textContent(), { timeout: 15_000 }).not.toBe(localEstimate);
    await expect(page.getByTestId('primer-tm-neb-unavailable')).toHaveCount(0);
    const q5Value = await tmValue.textContent();

    await page.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-phusion-0').click();
    await expect.poll(() => tmValue.textContent(), { timeout: 15_000 }).not.toBe(localEstimate);
    await expect(page.getByTestId('primer-tm-neb-unavailable')).toHaveCount(0);
    const phusionValue = await tmValue.textContent();
    expect(phusionValue).not.toBe(localEstimate);
    expect(phusionValue).not.toBe(q5Value);
  });
});
