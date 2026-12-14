// @electron-lane linux
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { TrackViewCommandResult } from '@waypoint/domain-services';
import { expect, test, fileTreeItemByName } from './electron-fixtures';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

test('creates, saves and reopens a native signal Track View through MCP with no reference tab', async ({
  page,
  workspace,
}) => {
  test.setTimeout(420_000);
  const errors: string[] = [];
  const failures: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400 && /\/external\/|\/genome\/|\/tiles\//u.test(response.url()))
      failures.push(`${response.status()} ${response.url()}`);
  });
  const fasta = join(workspace.dir, 'Synthetic comparison reference.fa');
  const signal = join(workspace.dir, 'Synthetic measured signal.bw');
  writeFileSync(fasta, `>chr1\n${'ACGT'.repeat(250)}\n>chr2\n${'AGCT'.repeat(500)}\n`);
  copyFileSync(resolve('e2e/electron/fixtures/agent-track-view-signal.bw'), signal);
  const imported = await page.evaluate(
    async (sourcePath) =>
      window.electronAPI.referenceAssets.importLocal({
        operationId: 'agent-native-track-view-reference',
        themeMode: 'light',
        sourcePath,
      }),
    fasta
  );
  expect(imported.status).toBe('ready');
  if (imported.status !== 'ready') throw new Error('Native reference preparation failed.');
  const referenceId = imported.entry.id;
  await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
  await test
    .info()
    .attach('before-command', { body: await page.screenshot(), contentType: 'image/png' });
  const client = new Client({ name: 'e2e4110-native-track-view', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const response = await client.callTool({ name, arguments: args });
    expect((response as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
    expect(response).toMatchObject({ structuredContent: { ok: true, result: { ok: true } } });
    return (response as { structuredContent: { result: T } }).structuredContent.result;
  }
  try {
    const references = await call<TrackViewCommandResult>('track_views', {
      operation: 'references',
    });
    expect(references.references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: referenceId,
          chromosomes: [
            { chrom: 'chr1', length: 1000 },
            { chrom: 'chr2', length: 2000 },
          ],
        }),
      ])
    );
    const input = {
      operation: 'create',
      project: workspace.dir,
      referenceId,
      requestId: 'native-signal-comparison',
      name: 'Native agent comparison',
      path: 'Native comparison.dnaforge-track-view.json',
      viewport: { chrom: 'chr2', start0: 0, end0: 100 },
      tracks: [
        {
          source: { kind: 'path', path: signal },
          format: 'bigwig',
          label: 'Measured signal',
          color: '#d97706',
          heightPx: 120,
          range: { min: 0, max: 12 },
        },
      ],
    };
    const saved = await call<TrackViewCommandResult>('track_views', input);
    expect(saved.warning).toBeUndefined();
    expect(saved).toMatchObject({
      operation: 'create',
      referenceId,
      viewport: { start0: 1000, end0: 1100 },
      tracks: [{ label: 'Measured signal', visible: true, color: '#d97706', heightPx: 120 }],
    });
    await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
    const artifact = JSON.parse(readFileSync(saved.path!, 'utf8'));
    expect(artifact).toMatchObject({
      id: saved.documentId,
      kind: 'track-view',
      reference: { assemblyId: referenceId },
      dataTracks: [
        {
          source: {
            formatId: 'bigwig',
            referenceReceipt: { status: 'compatible', checkedContigs: 2 },
          },
          quantitativePresentation: { scale: { mode: 'fixed', min: 0, max: 12 } },
        },
      ],
    });
    expect(await call<TrackViewCommandResult>('track_views', input)).toEqual(saved);
    expect(
      await call<TrackViewCommandResult>('track_views', {
        operation: 'inspect',
        project: workspace.dir,
        path: saved.path,
      })
    ).toMatchObject({ documentId: saved.documentId, revision: saved.revision });
    for (let attempt = 0; attempt < 2; attempt++) {
      const opened = await call<{ tabId: string }>('app_views', {
        operation: { kind: 'open', viewId: saved.documentId },
      });
      await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
        'data-coordinate-ready',
        'true',
        { timeout: 60_000 }
      );
      await expect(page.getByRole('checkbox', { name: 'Show Measured signal' })).toBeChecked();
      await expect
        .poll(
          () =>
            page.evaluate((trackId) => {
              const renderer = (
                window as unknown as {
                  __webglRenderer?: {
                    getTrackDiagnostics(id: string): { mode?: string; barCount?: number } | null;
                  };
                }
              ).__webglRenderer;
              const track = renderer?.getTrackDiagnostics(trackId);
              return track?.mode === 'signal' ? (track.barCount ?? 0) : 0;
            }, saved.tracks![0].trackId),
          { timeout: 60_000 }
        )
        .toBeGreaterThan(0);
      const inspected = await call<{
        assemblyId: string;
        chrom: string;
        start0: number;
        end0: number;
        tracks: unknown[];
      }>('inspect_indexed_current_view', {});
      expect(inspected).toMatchObject({
        chrom: 'chr2',
        start0: 0,
        end0: 100,
        tracks: [
          expect.objectContaining({
            label: 'Measured signal',
            color: '#d97706',
            heightPx: 120,
            quantitative: expect.objectContaining({
              scale: expect.objectContaining({ mode: 'fixed', min: 0, max: 12 }),
            }),
          }),
        ],
      });
      await test.info().attach(`native-view-${attempt}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await test.info().attach(`state-${attempt}`, {
        body: JSON.stringify({ saved, artifact, inspected }),
        contentType: 'application/json',
      });
      await call('app_views', { operation: { kind: 'close', tabId: opened.tabId } });
      await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
    }
    const missingId = 'track-view-missing-source-isolation';
    const missingPath = join(workspace.dir, 'Unavailable signal.bw');
    await page.evaluate(
      async ({ artifact, missingId, missingPath, root }) => {
        const document = {
          ...artifact,
          id: missingId,
          name: 'Unavailable signal view',
          dataTracks: artifact.dataTracks.map((track: (typeof artifact.dataTracks)[number]) => {
            const { request: _request, admittedAt: _admittedAt, ...source } = track.source;
            return {
              ...track,
              source: {
                ...source,
                admissionVersion: 1,
                fingerprint: 'missing-source-isolation',
                uri: `file://${missingPath}`,
                input: { kind: 'path', path: missingPath },
              },
            };
          }),
        };
        await window.electronAPI.trackViews.save({
          document,
          expectedRevision: null,
          destination: {
            workspaceRoot: root,
            path: `${root}/Unavailable signal view.dnaforge-track-view.json`,
          },
        });
      },
      { artifact, missingId, missingPath, root: workspace.dir }
    );
    const observedStatuses: string[] = [];
    await page.exposeFunction('recordMissingSourceStatus', (status: string) => {
      observedStatuses.push(status);
    });
    for (let cycle = 0; cycle < 8; cycle++) {
      const missing = await call<{ tabId: string }>('app_views', {
        operation: { kind: 'open', viewId: missingId },
      });
      const trackId = saved.tracks![0].trackId;
      const trackError = page.getByTestId(`ucsc-track-stream-error-${trackId}`);
      await expect(trackError).toContainText('local track file is missing or unavailable');
      observedStatuses.length = 0;
      await page.evaluate((trackId) => {
        const runtime = window as unknown as {
          recordMissingSourceStatus(status: string): Promise<void>;
          missingSourceObserver?: MutationObserver;
        };
        const observer = new MutationObserver(() => {
          const error = document.querySelector(
            `[data-testid="ucsc-track-stream-error-${trackId}"]`
          );
          const recovering = document.querySelector(
            `[data-testid="ucsc-track-stream-recovering-${trackId}"]`
          );
          void runtime.recordMissingSourceStatus(
            recovering ? 'recovering' : error ? 'blocked' : 'absent'
          );
        });
        observer.observe(document.querySelector('[data-testid="indexed-genome-tab"]')!, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        runtime.missingSourceObserver = observer;
      }, trackId);
      await page.getByLabel('Window size').selectOption('500');
      for (const position of ['1001', '1501', '2001', '1001']) {
        await page.getByLabel('Go to coordinate').fill(position);
        await page.getByLabel('Go to coordinate').press('Enter');
        await expect(trackError).toContainText('local track file is missing or unavailable');
        await expect(page.getByTestId(`ucsc-track-stream-recovering-${trackId}`)).toHaveCount(0);
      }
      await page.evaluate(() => {
        (
          window as unknown as { missingSourceObserver: MutationObserver }
        ).missingSourceObserver.disconnect();
      });
      expect(observedStatuses.length).toBeGreaterThan(0);
      expect([...new Set(observedStatuses)]).toEqual(['blocked']);
      await test.info().attach(`missing-source-navigation-${cycle}`, {
        body: JSON.stringify({ missingId, trackId, observedStatuses }),
        contentType: 'application/json',
      });
      await page.getByRole('checkbox', { name: 'Show Measured signal' }).uncheck();
      const missingTab = page.getByTestId(`tab-${missing.tabId}`);
      await missingTab.getByRole('button', { name: /^Close /u }).click();
      const prompt = page.getByRole('dialog', { name: 'Do you want to save changes?' });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: "Don't Save" }).click();
      await expect(missingTab).toHaveCount(0);
      await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
      await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
      const notebookTitle = `Independent report after Track View discard ${cycle}`;
      writeFileSync(
        join(workspace.dir, `${notebookTitle}.md`),
        `# ${notebookTitle}\n\nPreserved result.\n`
      );
      const notebookPaths = notebookPackagePaths(join(workspace.dir, notebookTitle));
      await expect
        .poll(
          () => {
            try {
              return readFileSync(notebookPaths.metaPath, 'utf8');
            } catch {
              return '';
            }
          },
          { timeout: 30_000 }
        )
        .toContain('waypoint.notebook.v1');
      await expect(page.getByTestId('toast-error')).toHaveCount(0);
      await test.info().attach(`plasmid-and-independent-notebook-after-discard-${cycle}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      expect(readFileSync(notebookPaths.markdownPath, 'utf8')).toContain('Preserved result.');
    }
    expect(errors).toEqual([]);
    expect(failures).toEqual([]);
  } finally {
    await client.close();
  }
});

test('Files paints a visible saved Track View before native admission and file reads complete', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(420_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const fasta = join(workspace.dir, 'First frame reference.fa');
  const signal = join(workspace.dir, 'First frame signal.bw');
  writeFileSync(fasta, `>chr1\n${'ACGT'.repeat(250)}\n>chr2\n${'AGCT'.repeat(500)}\n`);
  copyFileSync(resolve('e2e/electron/fixtures/agent-track-view-signal.bw'), signal);
  const imported = await page.evaluate(
    async (sourcePath) =>
      window.electronAPI.referenceAssets.importLocal({
        operationId: 'first-frame-native-reference',
        themeMode: 'light',
        sourcePath,
      }),
    fasta
  );
  expect(imported.status).toBe('ready');
  if (imported.status !== 'ready') throw new Error('Native reference preparation failed.');
  const client = new Client({ name: 'first-frame-native-view', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const saved = await client.callTool({
    name: 'track_views',
    arguments: {
      operation: 'create',
      project: workspace.dir,
      referenceId: imported.entry.id,
      requestId: 'first-frame-native-view',
      name: 'First frame signal',
      path: 'First frame signal.dnaforge-track-view.json',
      viewport: { chrom: 'chr2', start0: 0, end0: 100 },
      tracks: [
        {
          source: { kind: 'path', path: signal },
          format: 'bigwig',
          label: 'Measured signal',
          color: '#d97706',
          heightPx: 120,
          range: { min: 0, max: 12 },
        },
      ],
    },
  });
  expect(saved.isError, JSON.stringify(saved)).not.toBe(true);
  const result = (saved.structuredContent as { result: TrackViewCommandResult }).result;
  expect(result).toMatchObject({ ok: true });
  const savedPath = result.path!;
  const original = readFileSync(savedPath, 'utf8');
  await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
  const tree = page.getByRole('tree', { name: 'Project files' });
  const file = tree.locator(`[data-entry-path=${JSON.stringify(savedPath)}]`);
  await expect(file).toBeVisible();
  const held = { admission: [] as ServerResponse[], read: [] as ServerResponse[] };
  const released = { admission: false, read: false };
  const gate = createServer((request, response) => {
    const kind = request.url === '/admission' ? 'admission' : 'read';
    held[kind].push(response);
    if (released[kind]) response.end('released');
  });
  gate.listen(0, '127.0.0.1');
  await once(gate, 'listening');
  const address = gate.address();
  if (!address || typeof address === 'string') throw new Error('Read gate has no TCP address.');
  const release = (kind: 'admission' | 'read') => {
    released[kind] = true;
    for (const response of held[kind]) response.end('released');
  };
  try {
    await electronApp.evaluate(
      ({ ipcMain }, { root, path, gateUrl }) => {
        type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
          ._invokeHandlers;
        for (const [channel, kind] of [
          ['workspace:indexManagedCatalogHead', 'admission'],
          ['trackViews:read', 'read'],
        ] as const) {
          const original = handlers.get(channel);
          if (!original) throw new Error(`Native handler missing: ${channel}`);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async (event, ...args) => {
            if (
              (kind === 'admission' &&
                typeof args[0] === 'object' &&
                args[0] !== null &&
                'repoPath' in args[0] &&
                args[0].repoPath === root) ||
              (kind === 'read' && args[0] === path)
            ) {
              const response = await fetch(`${gateUrl}/${kind}`);
              if (!response.ok) throw new Error(`Native ${kind} gate was not released.`);
            }
            return original(event, ...args);
          });
        }
      },
      { root: workspace.dir, path: savedPath, gateUrl: `http://127.0.0.1:${address.port}` }
    );
    await page.evaluate(() => {
      const scope = window as typeof window & { __nativeFirstFrame?: unknown };
      document.addEventListener(
        'dblclick',
        () => {
          const previous =
            document
              .querySelector('[role="tab"][aria-selected="true"]')
              ?.getAttribute('data-tab-id') ?? null;
          const sample = () => {
            const active = document.querySelector('[role="tab"][aria-selected="true"]');
            const tabId = active?.getAttribute('data-tab-id') ?? null;
            if (!active || tabId === previous) {
              requestAnimationFrame(sample);
              return;
            }
            const rect = active.getBoundingClientRect();
            scope.__nativeFirstFrame = {
              text: active.textContent ?? null,
              tabId,
              visibility: getComputedStyle(active).visibility,
              display: getComputedStyle(active).display,
              width: rect.width,
              height: rect.height,
            };
          };
          requestAnimationFrame(sample);
        },
        { capture: true, once: true }
      );
    });
    await file.dblclick();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as typeof window & { __nativeFirstFrame?: unknown }).__nativeFirstFrame ?? null
        )
      )
      .not.toBeNull();
    const first = await page.evaluate(
      () =>
        (
          window as typeof window & {
            __nativeFirstFrame?: {
              text: string | null;
              tabId: string | null;
              visibility: string | null;
              display: string | null;
              width: number;
              height: number;
            };
          }
        ).__nativeFirstFrame!
    );
    await test.info().attach('native-first-frame', {
      body: JSON.stringify(first, null, 2),
      contentType: 'application/json',
    });
    expect(first.text).toContain('First frame signal');
    expect(first.visibility).toBe('visible');
    expect(first.display).not.toBe('none');
    expect(first.width).toBeGreaterThan(0);
    expect(first.height).toBeGreaterThan(0);
    expect(first.tabId).toBeTruthy();
    await expect.poll(() => held.admission.length).toBeGreaterThan(0);
    expect(held.read).toHaveLength(0);
    await expect(page.getByTestId('canvas-loading-tab')).toBeVisible();
    release('admission');
    await expect.poll(() => held.read.length).toBeGreaterThan(0);
    await expect(page.getByTestId('canvas-loading-tab')).toBeVisible();
    expect(
      await page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-tab-id')
    ).toBe(first.tabId);
    release('read');
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    expect(
      await page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-tab-id')
    ).toBe(first.tabId);
    await expect(page.getByRole('checkbox', { name: 'Show Measured signal' })).toBeChecked();
    await expect
      .poll(
        () =>
          page.evaluate((trackId) => {
            const renderer = (
              window as unknown as {
                __webglRenderer?: {
                  getTrackDiagnostics(id: string): { mode?: string; barCount?: number } | null;
                };
              }
            ).__webglRenderer;
            const track = renderer?.getTrackDiagnostics(trackId);
            return track?.mode === 'signal' ? (track.barCount ?? 0) : 0;
          }, result.tracks![0].trackId),
        { timeout: 60_000 }
      )
      .toBeGreaterThan(0);
    expect(readFileSync(savedPath, 'utf8')).toBe(original);
    await expect(tree).toBeVisible();
    await expect(page.getByTestId('toast-stack-item')).toHaveCount(0);
    expect(errors).toEqual([]);
    await test.info().attach('native-first-frame-loaded', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    release('admission');
    release('read');
    gate.closeAllConnections();
    await new Promise<void>((resolve) => gate.close(() => resolve()));
    await client.close();
  }
});
