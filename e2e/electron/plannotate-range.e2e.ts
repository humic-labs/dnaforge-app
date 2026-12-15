// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';
import type { Page, Route } from '@playwright/test';

async function currentCanvasSelection(page: Page) {
  return page.evaluate(() => {
    const map =
      (window as { __test?: { canvasInteraction?: Record<string, { canvasSelection: unknown }> } })
        .__test?.canvasInteraction ?? {};
    const path = Object.keys(map)[0];
    return path ? (map[path]?.canvasSelection ?? null) : null;
  });
}

async function seedCanvasSelection(
  page: Page,
  path: string,
  selection: { start: number; end: number }
) {
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(
    (p) => {
      const bridges =
        (window as { __test?: { sequenceSelection?: Record<string, unknown> } }).__test
          ?.sequenceSelection ?? {};
      return Boolean(bridges[p] ?? bridges[Object.keys(bridges)[0]]);
    },
    path,
    { timeout: 30_000 }
  );
  await page.evaluate(
    ({ p, selection }) => {
      const bridges = (
        window as unknown as {
          __test: { sequenceSelection: Record<string, { setSelection: (s: unknown) => void }> };
        }
      ).__test.sequenceSelection;
      const bridge = bridges[p] ?? bridges[Object.keys(bridges)[0]];
      if (!bridge) throw new Error(`Missing sequence selection bridge for ${p}`);
      bridge.setSelection({ kind: 'range', ...selection });
    },
    { p: path, selection }
  );
  await expect
    .poll(() => currentCanvasSelection(page), { timeout: 5_000 })
    .toEqual(expect.objectContaining(selection));
}

type ExecuteBody = { sequence?: string; linear?: boolean; start?: number; end?: number };

async function captureExecute(page: Page): Promise<() => ExecuteBody | null> {
  let captured: ExecuteBody | null = null;
  await page.route('**/operations/annotation', async (route: Route) => {
    try {
      const submission = route.request().postDataJSON() as {
        input?: ExecuteBody;
        subject?: Record<string, unknown>;
      };
      captured = submission.input ?? null;
      const now = Date.now() / 1000;
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          id: crypto.randomUUID(),
          kind: 'annotation',
          kind_contract_version: 1,
          state: 'queued',
          subject: {
            ...(submission.subject ?? {}),
            input_revision: 'annotation-input-v1:intercepted-guide-check',
          },
          actor_kind: 'human',
          actor_id: 'guide-check',
          channel: 'desktop_ui',
          owner_instance_id: 'guide-check',
          version: 1,
          created_at: now,
          updated_at: now,
          started_at: null,
          settled_at: null,
          cancel_requested_at: null,
          cancellation_mode: 'queued_only',
          cancellation_availability: 'available',
          result_status: null,
          error: null,
        }),
      });
    } catch {
      captured = null;
      await route.abort();
    }
  });
  return () => captured;
}

test.describe('pLannotate — annotate a selection', () => {
  test.beforeEach(async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('sends the subrange {start,end} (0-indexed half-open) on the wire', async ({
    page,
    workspace,
  }) => {
    await seedCanvasSelection(page, workspace.gbFile, { start: 12, end: 45 });
    const getBody = await captureExecute(page);

    await page.click('[data-testid="toolbar-auto-annotate"]');
    await page.getByRole('tab', { name: /plannotate/i }).click();

    await page.getByTestId('plannotate-range-enabled').check();
    await expect(page.getByTestId('plannotate-range-start')).toHaveValue('13');
    await expect(page.getByTestId('plannotate-range-end')).toHaveValue('46');

    await page.getByRole('button', { name: /run plannotate/i }).click();

    await expect.poll(getBody, { timeout: 10_000 }).not.toBeNull();
    const body = getBody()!;
    expect(body.start).toBe(12);
    expect(body.end).toBe(46);
    expect(typeof body.sequence).toBe('string');
  });

  test('control OFF sends no subrange — the whole sequence runs', async ({ page, workspace }) => {
    await seedCanvasSelection(page, workspace.gbFile, { start: 12, end: 45 });
    const getBody = await captureExecute(page);

    await page.click('[data-testid="toolbar-auto-annotate"]');
    await page.getByRole('tab', { name: /plannotate/i }).click();
    await page.getByRole('button', { name: /run plannotate/i }).click();

    await expect.poll(getBody, { timeout: 10_000 }).not.toBeNull();
    const body = getBody()!;
    expect(body.start).toBeUndefined();
    expect(body.end).toBeUndefined();
    expect(typeof body.sequence).toBe('string');
  });
});
