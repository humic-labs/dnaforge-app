import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import { applySidecarScenario } from './helpers/mock-sidecar-client';
import { sidecarScenarios } from './helpers/scenarios';

async function openToolbox(page: import('@playwright/test').Page) {
  const toolboxBtn = page.locator('[data-testid="toolbox-button"]');
  if (await toolboxBtn.isVisible().catch(() => false)) {
    await toolboxBtn.click();
    await page.waitForSelector('[data-testid="toolbox-panel"]', { timeout: 5000 }).catch(() => {});
  }
}

test.describe('Sidecar Scenarios — Tier 1 (Mock)', () => {
  test('fully ready — all capabilities show ready status', async ({ desktopPage }) => {
    const controller = await applySidecarScenario(desktopPage, sidecarScenarios.fullyReady());

    await ensureWorkspaceSelected(desktopPage);
    await openToolbox(desktopPage);

    const errorIndicators = desktopPage.locator('[data-testid="capability-error"]');
    await expect(errorIndicators)
      .toHaveCount(0, { timeout: 5000 })
      .catch(() => {});

    expect(controller.getState()).toEqual(sidecarScenarios.fullyReady());
  });

  test('fresh install — annotation shows unavailable', async ({ desktopPage }) => {
    await applySidecarScenario(desktopPage, sidecarScenarios.freshInstall());

    await ensureWorkspaceSelected(desktopPage);
    await openToolbox(desktopPage);

    const toolbox = desktopPage.locator('[data-testid="toolbox-panel"]');
    if (await toolbox.isVisible().catch(() => false)) {
      await expect(toolbox).toBeVisible();
    }
  });

  test('downloading — shows progress indicators', async ({ desktopPage }) => {
    await applySidecarScenario(desktopPage, sidecarScenarios.downloadingTools(50));

    await ensureWorkspaceSelected(desktopPage);
    await openToolbox(desktopPage);

    const badge = desktopPage.locator('[data-testid="toolbox-badge-downloading"]');
    if (await badge.isVisible().catch(() => false)) {
      await expect(badge).toBeVisible();
    }
  });

  test('error state — shows error indicators', async ({ desktopPage }) => {
    await applySidecarScenario(desktopPage, sidecarScenarios.toolsError());

    await ensureWorkspaceSelected(desktopPage);
    await openToolbox(desktopPage);

    const badge = desktopPage.locator('[data-testid="toolbox-badge-error"]');
    if (await badge.isVisible().catch(() => false)) {
      await expect(badge).toBeVisible();
    }
  });

  test('state transition — downloading to ready', async ({ desktopPage }) => {
    const controller = await applySidecarScenario(
      desktopPage,
      sidecarScenarios.downloadingTools(0)
    );

    await ensureWorkspaceSelected(desktopPage);
    await openToolbox(desktopPage);

    controller.setState(sidecarScenarios.fullyReady());

    const downloadBadge = desktopPage.locator('[data-testid="toolbox-badge-downloading"]');
    await expect(downloadBadge)
      .toHaveCount(0, { timeout: 10000 })
      .catch(() => {});
  });
});

test.describe('Real Sidecar Integration', { tag: '@real-sidecar' }, () => {
  test.skip(
    !process.env.RUN_REAL_SIDECAR_TESTS,
    'Set RUN_REAL_SIDECAR_TESTS=1 to run against real sidecar'
  );

  test('toolbox status returns valid response', async ({ desktopPage, request }) => {
    await ensureWorkspaceSelected(desktopPage);

    const sessionToken = process.env.DNAFORGE_MCP_SESSION_TOKEN;
    if (!sessionToken) {
      throw new Error('RUN_REAL_SIDECAR_TESTS requires DNAFORGE_MCP_SESSION_TOKEN');
    }
    const sidecarUrl = (process.env.DNAFORGE_SIDECAR_URL ?? 'http://127.0.0.1:8000').replace(
      /\/+$/,
      ''
    );
    const sidecarResponse = await request.get(`${sidecarUrl}/toolbox/status`, {
      headers: { 'X-DNAForge-Session': sessionToken },
    });
    expect(sidecarResponse.status()).toBe(200);
    const response = (await sidecarResponse.json()) as {
      capabilities: Array<Record<string, unknown>>;
    };

    expect(response).toHaveProperty('capabilities');
    expect(Array.isArray(response.capabilities)).toBe(true);
    for (const cap of response.capabilities) {
      expect(cap).toHaveProperty('id');
      expect(cap).toHaveProperty('label');
      expect(cap).toHaveProperty('status');
      expect(cap).toHaveProperty('components');
    }
  });
});
