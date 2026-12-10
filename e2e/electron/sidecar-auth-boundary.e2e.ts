// @electron-lane linux
import { test, expect } from './electron-fixtures';
import type { ElectronApplication, Page } from '@playwright/test';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

type SidecarProbeResult = {
  status: number;
  bodyPreview: string;
  body?: unknown;
  threw: string | null;
};

async function waitForSidecar(page: Page, electronApp: ElectronApplication): Promise<void> {
  await expect
    .poll(
      async () => {
        const probe = await probeFromRenderer(page, '/health');
        return probe.status;
      },
      { timeout: 60_000, intervals: [250, 500, 1000] }
    )
    .toBe(200);

  await assertSidecarBelongsToThisApp(page, electronApp);
}

async function assertSidecarBelongsToThisApp(
  page: Page,
  electronApp: ElectronApplication
): Promise<void> {
  const mainSession = await electronApp.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: {
          getSidecarSessionState(): { token: string; state: string };
        };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    const snapshot = bridge.getSidecarSessionState();
    return {
      tokenConfigured: snapshot.token.length > 0,
      tokenAmbient: typeof process.env.DNAFORGE_MCP_SESSION_TOKEN === 'string',
    };
  });
  expect(mainSession.tokenConfigured, 'Electron main process has no current sidecar session').toBe(
    true
  );
  expect(mainSession.tokenAmbient, 'sidecar credential leaked into the ambient host env').toBe(
    false
  );

  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const apiUrl = await window.electronAPI.config.getApiUrl();
          const response = await fetch(`${apiUrl}/health`);
          const health = (await response.json()) as { route_features?: unknown };
          return {
            status: response.status,
            ownsDefaultDenyRoute:
              Array.isArray(health.route_features) &&
              health.route_features.includes('auth.default-deny.v1'),
          };
        }),
      {
        timeout: 60_000,
        intervals: [250, 500, 1000],
        message:
          'The sidecar answering this app is not the listener launched for its current session',
      }
    )
    .toEqual({ status: 200, ownsDefaultDenyRoute: true });
}

async function probeFromRenderer(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<SidecarProbeResult> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const api = (
        globalThis as {
          electronAPI?: {
            config?: { getApiUrl?: () => Promise<string> };
          };
        }
      ).electronAPI;
      const baseUrl = (await api?.config?.getApiUrl?.()) ?? '';
      const headers: Record<string, string> = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      try {
        const res = await fetch(`${baseUrl}${path}`, {
          method: method ?? 'GET',
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
        return { status: res.status, bodyPreview: text.slice(0, 400), body: parsed, threw: null };
      } catch (err) {
        return {
          status: -1,
          bodyPreview: '',
          threw: err instanceof Error ? err.message : String(err),
        };
      }
    },
    { path, method: init.method, body: init.body }
  );
}

async function sidecarBaseUrl(page: Page): Promise<string> {
  return page.evaluate(() => window.electronAPI.config.getApiUrl());
}

test.describe('sidecar authentication boundary (real app, real sidecar)', () => {
  test('native file-picker grants a live-session track receipt and rejects unselected paths', async ({
    page,
    electronApp,
    workspace,
  }) => {
    const selectedPath = join(workspace.dir, 'selected-genes.bed');
    const unselectedPath = join(workspace.dir, 'unselected-genes.bed');
    writeFileSync(selectedPath, 'chrI\t10\t50\tselected-gene\n');
    writeFileSync(unselectedPath, 'chrI\t60\t90\tunselected-gene\n');
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await installOpenDialogQueue(electronApp, [[selectedPath]]);
    try {
      const result = await page.evaluate(async () => {
        const selected = await window.electronAPI.dialog.open({
          title: 'Select a local BED track',
          filters: [{ name: 'BED tracks', extensions: ['bed'] }],
        });
        if (typeof selected !== 'string') throw new Error('Expected one native file selection.');
        const receipt = await window.electronAPI.dialog.authorizeLocalIndexedTrack({
          path: selected,
        });
        return { selected, receipt };
      });
      expect(result.selected).toBe(selectedPath);
      expect(result.receipt.canonicalPath).toBe(realpathSync(selectedPath));
      expect(result.receipt.authority).toMatch(/^[a-f0-9]{64}$/u);
      await assertSidecarBelongsToThisApp(page, electronApp);

      await expect(
        page.evaluate(
          (path) => window.electronAPI.dialog.authorizeLocalIndexedTrack({ path }),
          unselectedPath
        )
      ).rejects.toThrow('Select this local indexed track through the DNAForge file picker first.');
      expect(pageErrors).toEqual([]);
    } finally {
      await restoreOpenDialog(electronApp);
    }
  });

  test('the renderer never receives the sidecar session credential', async ({ page }) => {
    const exposed = await page.evaluate(() =>
      Object.prototype.hasOwnProperty.call(window.electronAPI, 'sidecarSession')
    );
    expect(exposed).toBe(false);
  });

  test('the trusted packaged file:// renderer is authenticated centrally', async ({
    page,
    electronApp,
  }) => {
    await waitForSidecar(page, electronApp);
    const result = await probeFromRenderer(page, '/services/');

    expect(result.threw).toBeNull();
    expect(result.status).toBe(200);
    expect(result.bodyPreview).toContain('plannotate_service');
  });

  test('the same request from a direct unauthenticated caller is refused', async ({
    page,
    electronApp,
  }) => {
    await waitForSidecar(page, electronApp);
    const response = await fetch(`${await sidecarBaseUrl(page)}/services/`);
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).not.toContain('plannotate_service');
    expect(body).toContain('BAD_SESSION');
  });

  test('a well-formed unauthenticated execute call runs no compute', async ({
    page,
    electronApp,
  }) => {
    await waitForSidecar(page, electronApp);
    const response = await fetch(`${await sidecarBaseUrl(page)}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sequence: 'ATGCGTACGTAGCTAGCTAGCATCGATCGATCGTAGCTAGCTA',
        linear: true,
      }),
    });
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).not.toContain('sequence_length');
    expect(body).not.toContain('features');
  });

  test('central injection covers representative trusted renderer routes', async ({
    page,
    electronApp,
  }) => {
    await waitForSidecar(page, electronApp);
    const results = await Promise.all([
      probeFromRenderer(page, '/services/'),
      probeFromRenderer(page, '/sidecar/status'),
      probeFromRenderer(page, '/openapi.json'),
    ]);

    expect(results.map(({ status, threw }) => ({ status, threw }))).toEqual([
      { status: 200, threw: null },
      { status: 200, threw: null },
      { status: 200, threw: null },
    ]);
  });

  test('anonymous health is minimal and carries no offline session verifier', async ({
    page,
    electronApp,
  }) => {
    await waitForSidecar(page, electronApp);
    const baseUrl = await sidecarBaseUrl(page);
    const expectedPublic = { status: 'healthy', service: 'molbio-api' };

    const publicHealth = await (await fetch(`${baseUrl}/health`)).json();
    expect(publicHealth).toEqual(expectedPublic);
    expect(JSON.stringify(publicHealth)).not.toContain('mcp_session_fingerprint');
    expect(JSON.stringify(publicHealth)).not.toContain('health_proof');

    const legacyChallenge = await (
      await fetch(`${baseUrl}/health?challenge=${'a'.repeat(64)}`)
    ).json();
    expect(legacyChallenge).toEqual(expectedPublic);

    const stale = await fetch(`${baseUrl}/health`, {
      headers: { 'X-DNAForge-Session': 'stale-session' },
    });
    expect(stale.status).toBe(401);

    const trusted = await probeFromRenderer(page, '/health');
    expect(trusted.status).toBe(200);
    expect(trusted.bodyPreview).not.toContain('mcp_session_fingerprint');
    expect((trusted.body as { route_features?: string[] }).route_features).toContain(
      'auth.default-deny.v1'
    );
    expect(trusted.bodyPreview).not.toContain('health_proof');
  });
});
