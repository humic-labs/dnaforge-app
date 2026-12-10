// @electron-lane linux
import { constants, mkdirSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ElectronApplication, Page } from '@playwright/test';

import { createIndexedBbiTrackId } from '../../packages/core/genome-data/src/indexed-bbi-track-source';
import { HOSTED_REFERENCE_CATALOG_V1 } from '../../apps/desktop/src/main/reference-assets/hosted-reference-catalog';
import { INTERNAL_TRACK_FIXTURES } from '../../apps/desktop/src/shared/internal-track-fixtures';
import {
  POWNALL_FIGURE_4N_ASSISTANT_MESSAGE,
  POWNALL_FIGURE_4N_CHAT_LABEL,
  POWNALL_FIGURE_4N_COMPOSITION,
  POWNALL_FIGURE_4N_PRESET_ID,
  POWNALL_FIGURE_4N_USER_MESSAGE,
} from '../../apps/desktop/src/test/scenarios/pownall-figure-4n';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
  withElectronMainContextRetry,
} from './custom-reference-import/native-open-dialog';
import { expect, test } from './electron-fixtures';
import {
  INTERNAL_TRACK_FIXTURES_SKIP_REASON,
  internalTrackFixturesPresent,
} from './helpers/internal-track-fixtures-present';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

const SHOWCASE_DIR = process.env.DNAFORGE_SHOWCASE_DIR;

const REPLAY_TRACKS = [
  {
    label: 'Pan-Pol II — WT 4 hpf',
    url: 'https://showcase.dnaforge.local/signals/pan-pol-ii.bw',
    color: '#8b5cf6',
    max: 11.7,
  },
  {
    label: 'Pol II pSer5 — WT 4 hpf',
    url: 'https://showcase.dnaforge.local/signals/pol-ii-pser5-wt.bw',
    color: '#d97706',
    max: 15.2,
  },
  {
    label: 'Pol II pSer5 — α-amanitin 4 hpf',
    url: 'https://showcase.dnaforge.local/signals/pol-ii-pser5-alpha-amanitin.bw',
    color: '#f59e0b',
    max: 15.2,
  },
  {
    label: 'Nanog — WT 3.5 hpf',
    url: 'https://showcase.dnaforge.local/signals/nanog.bw',
    color: '#0ea5e9',
    max: 5.43,
  },
] as const;

const FIGURE_4N_TRACKS = POWNALL_FIGURE_4N_COMPOSITION.tracks.map((track) => ({
  label: track.settings.label,
  url: track.url,
  color: track.settings.color,
  max: track.settings.quantitative.max,
}));

const FIGURE_4N_FULL_SOURCE_MAXIMA = [
  1729.148193359375, 245.08506774902344, 207.9448699951172, 47.79008102416992,
] as const;

const FIGURE_4N_SOURCE_SAMPLE_COUNTS = [42_905, 91_730, 54_564, 72_617] as const;

interface TrackSnapshot {
  trackId: string;
  order: number;
  visible: boolean;
  label: string;
  color: string;
  heightPx: number;
  quantitative?: {
    showRange: boolean;
    smoothingSigmaBins?: number;
    scale: { mode: string; transform: string; min?: number; max?: number };
    sourceSummary?: {
      targetSampleCount: number;
      sampleCount: number;
      fullMin: number;
      fullMax: number;
    };
  };
}

interface ComposedResult {
  ok: true;
  tabId: string;
  assemblyId: string;
  name: string;
  unsaved: true;
  tracks: TrackSnapshot[];
}

test.describe('composable Track Views through real MCP', () => {
  test('imports a signal-only pipeline manifest through Add data and retains rendered bars after reload', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    const genomicFailures: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400 && /showcase\.dnaforge\.local|\/tiles\//u.test(response.url())) {
        genomicFailures.push(`${response.status()} ${response.url()}`);
      }
    });

    const manifestPath = join(workspace.dir, 'outputs.dnaforge-tracks.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        contract: 'dnaforge.track-manifest.v2',
        assemblyId: 'grch38',
        artifacts: [
          {
            id: 'accessibility',
            url: REPLAY_TRACKS[0].url,
            formatId: 'bigwig',
            scientificKind: 'quantitative',
            label: 'Pipeline accessibility signal',
          },
        ],
        views: [],
      }),
      'utf8'
    );
    await setElectronContentSize(page, electronApp, 1680, 1200);
    await openCatalogReferenceShell(page, workspace.dir, 'grch38', 'GRCh38');
    await installOpenDialogQueue(electronApp, [[manifestPath]]);
    try {
      await page.getByTestId('track-gutter-add').first().click();
      const dialog = page.getByRole('dialog', { name: 'Add data' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('tab', { name: 'Files' }).click();
      await dialog.getByTestId('add-data-files-choose').click();
      await expect(dialog.getByTestId('add-data-files-notice')).toHaveText(
        'Attached outputs from outputs.dnaforge-tracks.json.',
        { timeout: 60_000 }
      );
      expect(await readOpenDialogCalls(electronApp)).toMatchObject([
        { returnedPaths: [manifestPath] },
      ]);
      await page.keyboard.press('Escape');
    } finally {
      await restoreOpenDialog(electronApp);
    }

    const client = await connectMcp(page, electronApp, 'pipeline-signal-only-e2e');
    let signalTrackId: string;
    try {
      await callToolResult(client, 'set_indexed_current_view', {
        chrom: 'chr1',
        start0: 900_000,
        end0: 940_000,
      });
      const inspected = await callToolResult<{ tracks: TrackSnapshot[] }>(
        client,
        'inspect_indexed_current_view',
        {}
      );
      expect(inspected.tracks).toMatchObject([
        { family: 'quantitative', label: 'Pipeline accessibility signal', visible: true },
      ]);
      expect(inspected.tracks).toHaveLength(1);
      signalTrackId = inspected.tracks[0].trackId;
    } finally {
      await client.close();
    }

    await expect(
      page.getByRole('checkbox', { name: 'Show Pipeline accessibility signal' })
    ).toBeChecked();
    const signalBars = () =>
      page.evaluate((trackId) => {
        const diagnostics = (
          window as unknown as {
            __webglRenderer?: {
              getTrackDiagnostics?: (id: string) => { mode?: string; barCount?: number } | null;
            };
          }
        ).__webglRenderer?.getTrackDiagnostics?.(trackId);
        return diagnostics?.mode === 'signal' ? (diagnostics.barCount ?? 0) : 0;
      }, signalTrackId);
    await expect.poll(signalBars, { timeout: 60_000 }).toBeGreaterThan(0);

    await page.reload();
    await expect(
      page.getByRole('checkbox', { name: 'Show Pipeline accessibility signal' })
    ).toBeChecked();
    await expect.poll(signalBars, { timeout: 60_000 }).toBeGreaterThan(0);
    const restoredClient = await connectMcp(page, electronApp, 'pipeline-signal-restored-e2e');
    try {
      const restored = await callToolResult<{ tracks: TrackSnapshot[] }>(
        restoredClient,
        'inspect_indexed_current_view',
        {}
      );
      expect(restored.tracks).toMatchObject([
        {
          trackId: signalTrackId,
          family: 'quantitative',
          label: 'Pipeline accessibility signal',
          visible: true,
        },
      ]);
      expect(restored.tracks).toHaveLength(1);
    } finally {
      await restoredClient.close();
    }
    expect(pageErrors).toEqual([]);
    expect(genomicFailures).toEqual([]);
  });

  test('authors a signal-first view without reads, renders it, and restores the same source', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    const genomicFailures: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400 && /showcase\.dnaforge\.local|\/tiles\//u.test(response.url())) {
        genomicFailures.push(`${response.status()} ${response.url()}`);
      }
    });

    await setElectronContentSize(page, electronApp, 1680, 1200);
    await openCatalogReferenceShell(page, workspace.dir, 'grch38', 'GRCh38');
    const client = await connectMcp(page, electronApp, 'signal-first-view-e2e');
    try {
      const advertisedComposer = (await listAllTools(client)).find(
        (tool) => tool.name === 'compose_indexed_track_view'
      );
      expect(JSON.stringify(advertisedComposer?.inputSchema)).toContain(
        'signal-with-read-evidence'
      );
      const composed = await callToolResult<ComposedResult>(client, 'compose_indexed_track_view', {
        name: 'Signal first, reads optional',
        preserveCurrentTracks: false,
        viewport: { chrom: 'chr1', start0: 900_000, end0: 940_000 },
        views: [
          {
            type: 'signal-with-read-evidence',
            signalUrl: REPLAY_TRACKS[0].url,
            label: 'Pan-Pol II signal only',
          },
        ],
      });
      expect(composed.tracks).toMatchObject([
        { family: 'quantitative', label: 'Pan-Pol II signal only', visible: true },
      ]);
      expect(composed.tracks).toHaveLength(1);
      const signalTrackId = composed.tracks[0].trackId;
      await expect(
        page.getByRole('checkbox', { name: 'Show Pan-Pol II signal only' })
      ).toBeChecked();
      const signalBars = () =>
        page.evaluate((trackId) => {
          const diagnostics = (
            window as unknown as {
              __webglRenderer?: {
                getTrackDiagnostics?: (id: string) => { mode?: string; barCount?: number } | null;
              };
            }
          ).__webglRenderer?.getTrackDiagnostics?.(trackId);
          return diagnostics?.mode === 'signal' ? (diagnostics.barCount ?? 0) : 0;
        }, signalTrackId);
      await expect.poll(signalBars, { timeout: 60_000 }).toBeGreaterThan(0);

      await page.reload();
      await expect(page.getByRole('tab', { name: 'Signal first, reads optional' })).toBeVisible();
      await expect(
        page.getByRole('checkbox', { name: 'Show Pan-Pol II signal only' })
      ).toBeChecked();
      await expect.poll(signalBars, { timeout: 60_000 }).toBeGreaterThan(0);
      await expect(
        page.locator(`[data-testid^="track-gutter-row-${composed.tabId}:"]`)
      ).toHaveCount(1);
    } finally {
      await client.close();
    }

    expect(pageErrors).toEqual([]);
    expect(genomicFailures).toEqual([]);
  });

  test('composes four quantitative tracks, round-trips gutter edits, renders, and restores', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(240_000);
    const pageErrors: string[] = [];
    const relevantConsoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /bigwig|indexed|genome|renderer tool|track view/i.test(message.text())
      ) {
        relevantConsoleErrors.push(message.text());
      }
    });

    await setElectronContentSize(page, electronApp, 1680, 1200);
    await openCatalogReferenceShell(page, workspace.dir, 'grch38', 'GRCh38');
    const client = await connectMcp(page, electronApp, 'e2e2836-composition-e2e');
    try {
      const tools = (await listAllTools(client)).map((entry) => entry.name);
      expect(tools).toEqual(
        expect.arrayContaining([
          'compose_indexed_track_view',
          'configure_indexed_track',
          'inspect_indexed_current_view',
          'set_indexed_current_view',
        ])
      );

      const composed = await compose(client, {
        name: 'Four-signal composition showcase',
        tracks: REPLAY_TRACKS,
        viewport: { chrom: 'chr1', start0: 900_000, end0: 940_000 },
      });
      expect(composed).toMatchObject({
        ok: true,
        assemblyId: 'grch38',
        name: 'Four-signal composition showcase',
        unsaved: true,
      });
      assertPaperStyleTrackState(composed.tracks, REPLAY_TRACKS);
      await expect(
        page.getByRole('tab', { name: 'Four-signal composition showcase' })
      ).toBeVisible();
      await assertVisibleTracks(page, composed.tabId, REPLAY_TRACKS);
      await assertRenderedSignals(page, REPLAY_TRACKS);
      await capture(page, '01-four-track-agent-composition.png');
      await expect
        .poll(
          () =>
            page
              .getByTestId('track-gutter-row-lane:reference')
              .evaluate((row) => row.scrollHeight - row.clientHeight),
          { message: 'Reference row content overflows its row' }
        )
        .toBeLessThanOrEqual(1);

      const nanog = composed.tracks[3];
      const nanogFixedMaximum = REPLAY_TRACKS[3].max;
      const configured = await callToolResult<{ ok: true; tabId: string; track: TrackSnapshot }>(
        client,
        'configure_indexed_track',
        {
          trackId: nanog.trackId,
          settings: {
            color: '#16a34a',
            heightPx: 140,
            quantitative: {
              mode: 'robust-global',
              transform: 'log1p',
              smoothingSigmaBins: 7.5,
              showRange: true,
            },
          },
        }
      );
      expect(configured.track).toMatchObject({
        trackId: nanog.trackId,
        color: '#16a34a',
        heightPx: 140,
        quantitative: {
          smoothingSigmaBins: 7.5,
          scale: { mode: 'robust-global', transform: 'log1p' },
        },
      });
      await page.getByLabel(`Open settings for ${nanog.label}`).click();
      const colorButton = page.getByRole('button', { name: `Color for ${nanog.label}` });
      await expect(colorButton).toHaveAttribute('data-color', '#16a34a');
      const heightInput = page.getByLabel(`Track height for ${nanog.label}`, { exact: true });
      await expect(heightInput).toHaveValue('140');
      await page.getByRole('button', { name: `Increase track height for ${nanog.label}` }).click();
      await expect(heightInput).toHaveValue('141');
      await expect
        .poll(async () => {
          const state = await callToolResult<{ tracks: TrackSnapshot[] }>(
            client,
            'inspect_indexed_current_view',
            {}
          );
          return state.tracks.find((track) => track.trackId === nanog.trackId)?.heightPx;
        })
        .toBe(141);
      await expect(
        page.getByRole('region', { name: `Settings for ${nanog.label}` }).getByRole('alert')
      ).toHaveCount(0);
      await page.getByRole('button', { name: `Decrease track height for ${nanog.label}` }).click();
      await expect(heightInput).toHaveValue('140');
      await expect(
        page.getByRole('combobox', { name: `Signal range for ${nanog.label}`, exact: true })
      ).toHaveValue('robust-global');
      await expect(
        page.getByRole('combobox', {
          name: `Signal transform for ${nanog.label}`,
          exact: true,
        })
      ).toHaveValue('log1p');
      await expect(
        page.getByRole('slider', {
          name: `Gaussian smoothing for ${nanog.label}`,
          exact: true,
        })
      ).toHaveValue('7.5');
      await expect.poll(() => readTrackSmoothing(page, nanog.trackId)).toBe(7.5);
      const nanogAxis = page.getByTestId(`quantitative-y-axis-${nanog.trackId}`);
      await expect(nanogAxis).toHaveAttribute('data-scale-transform', 'log1p');
      await expect(nanogAxis).toHaveAttribute(
        'aria-label',
        new RegExp(`Logarithmic y-axis for ${nanog.label}`)
      );
      await expect(nanogAxis.getByText('log', { exact: true })).toHaveCount(0);
      const logTickPositions = await nanogAxis
        .getByTestId('quantitative-y-axis-tick')
        .evaluateAll((ticks) => ticks.map((tick) => Number(tick.dataset.axisTickPosition)));
      expect(logTickPositions.length).toBeGreaterThanOrEqual(3);
      expect(logTickPositions.every((position) => position > 0 && position < 1)).toBe(true);
      expect(new Set(logTickPositions.map((position) => position.toFixed(3))).size).toBe(
        logTickPositions.length
      );
      await capture(page, '02-agent-controlled-log-scale-and-color.png');

      await colorButton.click();
      const colorDialog = page.getByRole('dialog', { name: `Color picker for ${nanog.label}` });
      await expect(colorDialog).toBeVisible();
      await heightInput.click();
      await expect(colorDialog).toHaveCount(0);
      await expect(page.getByRole('region', { name: `Settings for ${nanog.label}` })).toBeVisible();
      await setTrackColor(page, nanog.label, nanog.color);
      await page.getByLabel(`Track height for ${nanog.label}`, { exact: true }).fill('96');
      await page.getByLabel(`Track height for ${nanog.label}`, { exact: true }).press('Enter');
      await page
        .getByRole('combobox', { name: `Signal transform for ${nanog.label}`, exact: true })
        .selectOption('linear');
      await page
        .getByRole('combobox', { name: `Signal range for ${nanog.label}`, exact: true })
        .selectOption('fixed');
      await page.getByLabel(`Fixed signal minimum for ${nanog.label}`, { exact: true }).fill('0');
      await page
        .getByLabel(`Fixed signal minimum for ${nanog.label}`, { exact: true })
        .press('Enter');
      await page
        .getByLabel(`Fixed signal maximum for ${nanog.label}`, { exact: true })
        .fill(String(nanogFixedMaximum));
      await page
        .getByLabel(`Fixed signal maximum for ${nanog.label}`, { exact: true })
        .press('Enter');
      await page
        .getByRole('button', { name: `Increase fixed signal maximum for ${nanog.label}` })
        .click();
      await expect(
        page.getByLabel(`Fixed signal maximum for ${nanog.label}`, { exact: true })
      ).toHaveValue(String(nanogFixedMaximum + 1));
      await page
        .getByRole('button', { name: `Decrease fixed signal maximum for ${nanog.label}` })
        .click();

      const inspected = await callToolResult<{
        ok: true;
        assemblyId: string;
        start0: number;
        end0: number;
        tracks: TrackSnapshot[];
      }>(client, 'inspect_indexed_current_view', {});
      expect(inspected).toMatchObject({
        ok: true,
        assemblyId: 'grch38',
        start0: 900_000,
        end0: 940_000,
      });
      expect(inspected.tracks[3]).toMatchObject({
        trackId: nanog.trackId,
        color: nanog.color,
        heightPx: 96,
        quantitative: {
          showRange: true,
          smoothingSigmaBins: 7.5,
          scale: { mode: 'fixed', transform: 'linear', min: 0, max: nanogFixedMaximum },
        },
      });
      await capture(page, '03-manual-gutter-settings-read-back-by-agent.png');

      await page.reload();
      await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
      await expect(page.getByRole('checkbox', { name: `Show ${nanog.label}` })).toBeChecked();
      await page.getByLabel(`Open settings for ${nanog.label}`).click();
      const restoredColorButton = page.getByRole('button', { name: `Color for ${nanog.label}` });
      await expect(restoredColorButton).toHaveAttribute('data-color', nanog.color);
      await expect(page.getByLabel(`Track height for ${nanog.label}`, { exact: true })).toHaveValue(
        '96'
      );
      await expect(
        page.getByRole('combobox', { name: `Signal range for ${nanog.label}`, exact: true })
      ).toHaveValue('fixed');
      await expect(
        page.getByLabel(`Fixed signal maximum for ${nanog.label}`, { exact: true })
      ).toHaveValue(String(nanogFixedMaximum));
      await expect(
        page.getByRole('slider', {
          name: `Gaussian smoothing for ${nanog.label}`,
          exact: true,
        })
      ).toHaveValue('7.5');
      await expect.poll(() => readTrackSmoothing(page, nanog.trackId)).toBe(7.5);

      const colorField = page.getByTestId(`track-color-control-${nanog.trackId}`);
      const colorGeometry = await colorField.evaluate((field) => {
        const fieldRect = field.getBoundingClientRect();
        const points = [
          [fieldRect.left + 2, fieldRect.top + fieldRect.height / 2],
          [fieldRect.right - 2, fieldRect.top + fieldRect.height / 2],
          [fieldRect.left + fieldRect.width / 2, fieldRect.top + 2],
          [fieldRect.left + fieldRect.width / 2, fieldRect.top + fieldRect.height / 2],
          [fieldRect.left + fieldRect.width / 2, fieldRect.bottom - 2],
        ] as const;
        return {
          field: {
            left: fieldRect.left,
            top: fieldRect.top,
            width: fieldRect.width,
            height: fieldRect.height,
          },
          hits: points.map(([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return {
              x,
              y,
              tagName: hit?.tagName ?? null,
              testId: hit instanceof HTMLElement ? (hit.dataset.testid ?? null) : null,
              ariaLabel: hit instanceof HTMLElement ? hit.getAttribute('aria-label') : null,
              hitsControl: hit?.closest('button') === field,
            };
          }),
        };
      });
      expect(
        colorGeometry.hits.every((hit) => hit.hitsControl),
        JSON.stringify(colorGeometry)
      ).toBe(true);

      const maximumInput = page.getByLabel(`Fixed signal maximum for ${nanog.label}`, {
        exact: true,
      });
      await maximumInput.focus();
      const maximumStyle = await maximumInput.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          appearance: style.appearance,
          outlineColor: style.outlineColor,
          outlineStyle: style.outlineStyle,
        };
      });
      expect(maximumStyle.appearance).toBe('textfield');
      expect(maximumStyle.outlineColor).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
      const rangeSelect = page.getByRole('combobox', {
        name: `Signal range for ${nanog.label}`,
        exact: true,
      });
      const selectStyle = await rangeSelect.evaluate((element) => {
        const style = getComputedStyle(element);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d')!;
        context.font = style.font;
        const selectedLabel = element.options[element.selectedIndex]?.text ?? '';
        const bounds = element.getBoundingClientRect();
        const caret = element.nextElementSibling?.getBoundingClientRect();
        return {
          appearance: style.appearance,
          labelEnd:
            bounds.right -
            Number.parseFloat(style.borderRightWidth) -
            Number.parseFloat(style.paddingRight),
          caretStart: caret && caret.width > 0 ? caret.left : null,
          width: bounds.width,
          requiredWidth:
            context.measureText(selectedLabel).width +
            Number.parseFloat(style.paddingLeft) +
            Number.parseFloat(style.paddingRight) +
            2,
        };
      });
      expect(selectStyle.appearance).toBe('none');
      expect(selectStyle.caretStart).not.toBeNull();
      expect(selectStyle.labelEnd).toBeLessThanOrEqual(selectStyle.caretStart!);
      expect(selectStyle.width).toBeGreaterThanOrEqual(selectStyle.requiredWidth);

      await page.getByRole('button', { name: 'Reset to defaults' }).click();
      await expect(restoredColorButton).toHaveAttribute('data-color', '#3b82f6');
      await expect(page.getByLabel(`Track height for ${nanog.label}`, { exact: true })).toHaveValue(
        '96'
      );
      await expect(rangeSelect).toHaveValue('robust-global');
      await expect(
        page.getByRole('slider', { name: `Gaussian smoothing for ${nanog.label}` })
      ).toHaveValue('1');
      await expect.poll(() => readTrackSmoothing(page, nanog.trackId)).toBe(1);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
      await expect(restoredColorButton).toHaveAttribute('data-color', nanog.color);
      await expect(rangeSelect).toHaveValue('fixed');
      await expect(
        page.getByRole('slider', { name: `Gaussian smoothing for ${nanog.label}` })
      ).toHaveValue('7.5');
      await expect.poll(() => readTrackSmoothing(page, nanog.trackId)).toBe(7.5);
      await assertRenderedSignals(page, REPLAY_TRACKS);
      await capture(page, '04-restored-composed-view.png');
    } finally {
      await client.close();
    }

    expect(pageErrors, 'page errors during composition workflow').toEqual([]);
    expect(relevantConsoleErrors, 'relevant console errors during composition workflow').toEqual(
      []
    );
  });

  test('opens the saved Pownall Figure 4N view with four complete published BigWigs', async ({
    page,
    electronApp,
    relaunchElectron,
    userDataProfile,
  }) => {
    test.skip(!internalTrackFixturesPresent, INTERNAL_TRACK_FIXTURES_SKIP_REASON);
    test.setTimeout(300_000);
    const pageErrors: string[] = [];
    const relevantConsoleErrors: string[] = [];
    let unexpectedRendererLoads = 0;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /bigwig|indexed|genome|track view|devpanel|failed to apply/i.test(message.text())
      ) {
        relevantConsoleErrors.push(message.text());
      }
    });
    page.on('load', () => {
      unexpectedRendererLoads += 1;
    });
    await setElectronContentSize(page, electronApp, 1680, 1200);
    await waitForSidecarReady(electronApp);
    const previousDirectory = await electronApp.evaluate(() => process.cwd());
    const fixtureRoot = await mkdtemp(join(userDataProfile.path, 'track-inputs-'));
    try {
      await mkdir(join(fixtureRoot, '.git'));
      for (const { relativePath } of Object.values(INTERNAL_TRACK_FIXTURES)) {
        const target = join(fixtureRoot, relativePath);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(
          resolve(__dirname, '../..', relativePath),
          target,
          constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE
        );
      }
      await electronApp.evaluate((_electron, path) => process.chdir(path), fixtureRoot);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+.' : 'Control+Shift+.');
      await expect(page.getByText('Dev Scenarios', { exact: true })).toBeVisible();
      await page.getByLabel('Filter scenarios').fill('Pownall Figure 4N');
      const presetButton = page.getByTestId(`devpanel-${POWNALL_FIGURE_4N_PRESET_ID}`);
      await presetButton.click();
      await expect(presetButton).toHaveAttribute('aria-busy', 'true');
      await expect(presetButton.getByRole('status')).toContainText('Loading Pownall Figure 4N');
      await expect(page.getByRole('tab', { name: POWNALL_FIGURE_4N_COMPOSITION.name })).toBeVisible(
        {
          timeout: 60_000,
        }
      );
      await expect(page.getByRole('tab', { name: POWNALL_FIGURE_4N_CHAT_LABEL })).toBeVisible();
      await expect(page.getByRole('tab')).toHaveCount(2);
      await assertPownallSavedViewClean(page);
    } finally {
      await electronApp.evaluate((_electron, path) => process.chdir(path), previousDirectory);
      await rm(fixtureRoot, { recursive: true, force: true });
    }
    expect(unexpectedRendererLoads, 'the DevPanel click must not reload the renderer').toBe(0);

    await page.getByRole('tab', { name: POWNALL_FIGURE_4N_CHAT_LABEL }).click();
    await expect(page.getByRole('tab', { name: POWNALL_FIGURE_4N_CHAT_LABEL })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page.getByText(POWNALL_FIGURE_4N_USER_MESSAGE, { exact: true })).toBeVisible();
    await expect(
      page.getByText(POWNALL_FIGURE_4N_ASSISTANT_MESSAGE.split('\n')[0], { exact: true })
    ).toBeVisible();
    await capture(page, '05-pownall-figure-4n-chat.png');
    await assertPownallSavedViewClean(page);
    await page.getByRole('tab', { name: POWNALL_FIGURE_4N_COMPOSITION.name }).click();

    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    let inspected!: {
      ok: true;
      tabId: string;
      assemblyId: string;
      start0: number;
      end0: number;
      tracks: TrackSnapshot[];
    };
    const client = await connectMcp(page, electronApp, 'e2e2497-figure-4n-live');
    try {
      inspected = await callToolResult<{
        ok: true;
        tabId: string;
        assemblyId: string;
        start0: number;
        end0: number;
        tracks: TrackSnapshot[];
      }>(client, 'inspect_indexed_current_view', {});
      expect(inspected).toMatchObject({
        ok: true,
        assemblyId: 'danRer11',
        start0: POWNALL_FIGURE_4N_COMPOSITION.viewport.start0,
        end0: POWNALL_FIGURE_4N_COMPOSITION.viewport.end0,
      });
      assertPaperStyleTrackState(inspected.tracks, FIGURE_4N_TRACKS);
      for (const [index, track] of inspected.tracks.entries()) {
        expect(track.quantitative?.sourceSummary?.targetSampleCount).toBe(65_536);
        expect(track.quantitative?.sourceSummary?.sampleCount).toBe(
          FIGURE_4N_SOURCE_SAMPLE_COUNTS[index]
        );
        expect(track.quantitative?.sourceSummary?.fullMax).toBeCloseTo(
          FIGURE_4N_FULL_SOURCE_MAXIMA[index],
          4
        );
      }
      await assertVisibleTracks(page, inspected.tabId, FIGURE_4N_TRACKS);
      await assertRenderedSignals(page, FIGURE_4N_TRACKS);
      await assertTrackGutterPresentationWorkflow(page, electronApp, client, inspected.tracks);
      await assertPownallSavedViewClean(page);
      await capture(page, '06-pownall-figure-4n-live-recreation.png');
      await page.getByLabel(`Open settings for ${FIGURE_4N_TRACKS[1].label}`).click();
      await capture(page, '07-pownall-figure-4n-settings.png');
    } finally {
      await client.close();
    }

    const restartedPage = await relaunchElectron();
    restartedPage.on('pageerror', (error) => pageErrors.push(error.message));
    restartedPage.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /bigwig|indexed|genome|track view|devpanel|failed to apply/i.test(message.text())
      ) {
        relevantConsoleErrors.push(message.text());
      }
    });
    await expect(
      restartedPage.getByRole('tab', { name: POWNALL_FIGURE_4N_COMPOSITION.name })
    ).toBeVisible({ timeout: 120_000 });
    await restartedPage.getByRole('tab', { name: POWNALL_FIGURE_4N_COMPOSITION.name }).click();
    await expect(restartedPage.getByTestId('indexed-genome-tab')).toBeVisible({
      timeout: 120_000,
    });
    await assertVisibleTracks(restartedPage, inspected.tabId, FIGURE_4N_TRACKS);
    await assertRenderedSignals(restartedPage, FIGURE_4N_TRACKS);
    await assertPownallSavedViewClean(restartedPage);
    await restartedPage.getByLabel(`Open settings for ${FIGURE_4N_TRACKS[3].label}`).click();
    await expect(
      restartedPage.getByRole('slider', {
        name: `Gaussian smoothing for ${FIGURE_4N_TRACKS[3].label}`,
        exact: true,
      })
    ).toHaveValue('1');
    await capture(restartedPage, '08-pownall-figure-4n-cold-restart-settings.png');

    expect(pageErrors, 'page errors during Figure 4N recreation').toEqual([]);
    expect(relevantConsoleErrors, 'relevant console errors during Figure 4N recreation').toEqual(
      []
    );
  });
});

async function compose(
  client: Client,
  input: {
    name: string;
    tracks: typeof REPLAY_TRACKS | typeof FIGURE_4N_TRACKS;
    viewport: { chrom: string; start0: number; end0: number };
  }
): Promise<ComposedResult> {
  return callToolResult<ComposedResult>(client, 'compose_indexed_track_view', {
    name: input.name,
    preserveCurrentTracks: false,
    viewport: input.viewport,
    tracks: input.tracks.map((track) => ({
      kind: 'bigwig-url',
      url: track.url,
      settings: {
        label: track.label,
        color: track.color,
        heightPx: 96,
        quantitative: {
          mode: 'fixed',
          transform: 'linear',
          min: 0,
          max: track.max,
          showRange: true,
        },
      },
    })),
  });
}

async function assertPownallSavedViewClean(page: Page): Promise<void> {
  try {
    await expect(
      page
        .getByRole('tab', { name: POWNALL_FIGURE_4N_COMPOSITION.name })
        .getByLabel('Unsaved changes')
    ).toHaveCount(0);
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const runtime = window as unknown as {
        __test?: {
          getCanvasStore?: () => {
            panels: Record<string, { tabs: Array<Record<string, unknown>> }>;
          };
          workspaceViewer?: { getLastViewportRange?: () => unknown };
        };
        __laneContractStore?: {
          getState(): { lanesByOwnerId: Record<string, unknown> };
        };
      };
      return {
        tabs: Object.values(runtime.__test?.getCanvasStore?.().panels ?? {})
          .flatMap((panel) => panel.tabs)
          .filter((tab) => tab.type === 'sequence'),
        camera: runtime.__test?.workspaceViewer?.getLastViewportRange?.(),
        lanes: runtime.__laneContractStore?.getState().lanesByOwnerId,
      };
    });
    console.error('[saved-track-view-dirty-diagnostic]', JSON.stringify(diagnostic));
    throw error;
  }
}

function assertPaperStyleTrackState(
  actual: TrackSnapshot[],
  expected: typeof REPLAY_TRACKS | typeof FIGURE_4N_TRACKS
): void {
  expect(actual).toHaveLength(4);
  for (const [index, track] of expected.entries()) {
    expect(actual[index]).toMatchObject({
      order: index,
      visible: true,
      label: track.label,
      color: track.color,
      heightPx: 96,
      quantitative: {
        showRange: true,
        smoothingSigmaBins: 1,
        scale: { mode: 'fixed', transform: 'linear', min: 0, max: track.max },
      },
    });
  }
}

async function assertVisibleTracks(
  page: Page,
  tabId: string,
  tracks: typeof REPLAY_TRACKS | typeof FIGURE_4N_TRACKS
): Promise<void> {
  for (const track of tracks) {
    await expect(page.getByRole('checkbox', { name: `Show ${track.label}` })).toBeChecked({
      timeout: 120_000,
    });
  }
  await expect(page.locator(`[data-testid^="track-gutter-row-${tabId}:"]`)).toHaveCount(4);
}

async function assertRenderedSignals(
  page: Page,
  tracks: typeof REPLAY_TRACKS | typeof FIGURE_4N_TRACKS
): Promise<void> {
  for (const track of tracks) {
    const trackId = await currentTrackId(page, track.url);
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const diagnostics = (
              window as unknown as {
                __webglRenderer?: {
                  getTrackDiagnostics?: (trackId: string) => {
                    mode?: string;
                    barCount?: number;
                    scaleMode?: string | null;
                    scaleSource?: string | null;
                    displayColor?: string | null;
                    displayMax?: number | null;
                    clippedMarkerStyle?: string | null;
                    clippedMarkerThicknessPx?: number | null;
                  } | null;
                };
              }
            ).__webglRenderer?.getTrackDiagnostics?.(id);
            return diagnostics
              ? { ...diagnostics, rendered: (diagnostics.barCount ?? 0) > 0 }
              : null;
          }, trackId),
        { timeout: 120_000, intervals: [250, 500, 1_000] }
      )
      .toMatchObject({
        mode: 'signal',
        rendered: true,
        scaleMode: 'fixed',
        scaleSource: 'fixed',
        displayColor: track.color,
        displayMax: track.max,
        clippedMarkerStyle: 'same-hue-cap',
        clippedMarkerThicknessPx: 2,
      });
  }
}

async function assertTrackGutterPresentationWorkflow(
  page: Page,
  electronApp: ElectronApplication,
  client: Client,
  tracks: ReadonlyArray<TrackSnapshot>
): Promise<void> {
  for (const track of tracks) {
    const axis = page.getByTestId(`quantitative-y-axis-${track.trackId}`);
    await expect(axis).toBeVisible();
    await expect(axis).toHaveAttribute('data-scale-transform', 'linear');
    await expect(axis).toHaveAttribute(
      'aria-label',
      new RegExp(`Linear y-axis for ${track.label}`)
    );
    await expect(axis.getByText('linear', { exact: true })).toHaveCount(0);
    expect(
      await axis.evaluate((element) =>
        Boolean(element.closest('[data-testid="indexed-genome-canvas-host"]'))
      )
    ).toBe(true);
    const geometry = await axis.evaluate((element) => {
      const host = element.closest<HTMLElement>('[data-testid="indexed-genome-canvas-host"]')!;
      const spine = element.querySelector<HTMLElement>(
        '[data-testid="quantitative-y-axis-spine"]'
      )!;
      const axisRect = element.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      const spineRect = spine.getBoundingClientRect();
      const tickRects = [
        ...element.querySelectorAll<HTMLElement>('[data-testid="quantitative-y-axis-tick"]'),
      ].map((tick) => tick.getBoundingClientRect());
      return {
        axisLeft: axisRect.left,
        axisTop: axisRect.top,
        axisBottom: axisRect.bottom,
        hostLeft: hostRect.left,
        spineLeft: spineRect.left,
        spineRight: spineRect.right,
        ticks: tickRects.map((tick) => ({
          left: tick.left,
          right: tick.right,
          top: tick.top,
          bottom: tick.bottom,
        })),
      };
    });
    expect(geometry.axisLeft).toBe(geometry.hostLeft);
    expect(geometry.spineLeft).toBe(geometry.hostLeft);
    expect(geometry.ticks.length).toBeGreaterThanOrEqual(3);
    await expect(axis).toHaveAttribute('data-tick-count', String(geometry.ticks.length));
    for (const tick of geometry.ticks) {
      expect(tick.left).toBe(geometry.spineLeft);
      expect(tick.right).toBeGreaterThan(geometry.spineRight);
      expect(tick.top).toBeGreaterThan(geometry.axisTop);
      expect(tick.bottom).toBeLessThan(geometry.axisBottom);
    }
  }

  const settingsTrack = tracks[1];
  const settingsButton = page.getByLabel(`Open settings for ${settingsTrack.label}`);
  const narrowGutter = page.getByTestId('track-gutter');
  const gutterBounds = await narrowGutter.boundingBox();
  const resizeBounds = await page.getByLabel('Resize track gutter').boundingBox();
  if (!gutterBounds || !resizeBounds)
    throw new Error('Track gutter resize controls are unavailable.');
  const resizeStartX = resizeBounds.x + resizeBounds.width / 2;
  const desiredGutterWidth = 160;
  await page.mouse.move(resizeStartX, resizeBounds.y + 120);
  await page.mouse.down();
  await page.mouse.move(
    resizeStartX + desiredGutterWidth - gutterBounds.width,
    resizeBounds.y + 120,
    { steps: 4 }
  );
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await narrowGutter.boundingBox())?.width ?? 0))
    .toBe(desiredGutterWidth);

  const trackName = page.locator('[data-testid^="track-gutter-name-"]', {
    hasText: settingsTrack.label,
  });
  await expect(trackName).toHaveAttribute('data-name-layout', 'wrapped');
  const nameLayout = await trackName.evaluate((element) => {
    const row = element.closest<HTMLElement>('[data-track-gutter-row]')!;
    const actions = row.querySelector<HTMLElement>('[data-testid^="track-gutter-actions-"]');
    const actionCluster = row.querySelector<HTMLElement>(
      '[data-testid^="track-gutter-action-cluster-"]'
    );
    const style = getComputedStyle(element);
    const rowRect = row.getBoundingClientRect();
    const nameRect = element.getBoundingClientRect();
    const actionsRect = actions?.getBoundingClientRect();
    const actionClusterRect = actionCluster?.getBoundingClientRect();
    return {
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      horizontallyClipped: element.scrollWidth > element.clientWidth + 1,
      verticallyClipped:
        element.scrollHeight > element.clientHeight + 1 || nameRect.bottom > rowRect.bottom,
      controlsUseTopToolbar:
        actions?.dataset.controlPlacement === 'top-toolbar' &&
        actionsRect !== undefined &&
        actionsRect.bottom <= nameRect.top,
      actionsAnchoredRight:
        actionClusterRect !== undefined && Math.abs(actionClusterRect.right - nameRect.right) <= 1,
      settingsLivesInToolbar: Boolean(
        actions?.querySelector('button[aria-label^="Open settings for "]')
      ),
      nameUsesRowBodyWidth: nameRect.width >= rowRect.width - 18,
    };
  });
  expect(nameLayout).toMatchObject({
    whiteSpace: 'normal',
    horizontallyClipped: false,
    verticallyClipped: false,
    controlsUseTopToolbar: true,
    actionsAnchoredRight: true,
    settingsLivesInToolbar: true,
    nameUsesRowBodyWidth: true,
  });
  expect(nameLayout.textOverflow).not.toBe('ellipsis');

  const settingsTrackRow = trackName.locator('xpath=ancestor::*[@data-track-gutter-row]').first();
  await expect(settingsTrackRow.locator('[data-testid^="track-gutter-status-"]')).toHaveCount(0);
  const gripDotCenters = await settingsTrackRow
    .getByRole('button', { name: `Move ${settingsTrack.label}` })
    .locator('circle')
    .evaluateAll((dots) =>
      dots.map((dot) => {
        const rect = dot.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })
    );
  expect(gripDotCenters).toHaveLength(6);
  const gripColumns = [...new Set(gripDotCenters.map((point) => point.x))].sort(
    (left, right) => left - right
  );
  const gripRows = [...new Set(gripDotCenters.map((point) => point.y))].sort(
    (left, right) => left - right
  );
  expect(gripColumns).toHaveLength(2);
  expect(gripRows).toHaveLength(3);
  expect(gripColumns[1] - gripColumns[0]).toBeCloseTo(6, 1);
  expect(gripRows[1] - gripRows[0]).toBeCloseTo(6, 1);
  expect(gripRows[2] - gripRows[1]).toBeCloseTo(6, 1);

  await trackName.hover();
  await expect(page.locator('[role="tooltip"]:visible')).toHaveCount(0);

  const heightDivider = page.getByRole('separator', {
    name: `Resize ${settingsTrack.label} track height`,
  });
  await expect(heightDivider).toHaveAttribute('aria-valuenow', String(settingsTrack.heightPx));
  const heightDividerBounds = await heightDivider.boundingBox();
  if (!heightDividerBounds) throw new Error('Track-height divider has no screen bounds.');
  const heightDividerLine = heightDivider.locator('[data-line-thickness-px="1"]');
  const heightDividerLineBounds = await heightDividerLine.boundingBox();
  if (!heightDividerLineBounds) throw new Error('Track-height divider line has no screen bounds.');
  expect(heightDividerLineBounds.height).toBe(1);
  expect(Math.abs(heightDividerLineBounds.x - heightDividerBounds.x)).toBeLessThanOrEqual(0.1);
  expect(
    Math.abs(
      heightDividerLineBounds.x +
        heightDividerLineBounds.width -
        (heightDividerBounds.x + heightDividerBounds.width)
    )
  ).toBeLessThanOrEqual(0.1);
  const clippedHeightPx = 40;
  const heightDragDelta = clippedHeightPx - settingsTrack.heightPx;
  await page.mouse.move(
    heightDividerBounds.x + heightDividerBounds.width / 2,
    heightDividerBounds.y + heightDividerBounds.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    heightDividerBounds.x + heightDividerBounds.width / 2,
    heightDividerBounds.y + heightDividerBounds.height / 2 + heightDragDelta,
    { steps: 6 }
  );
  await page.mouse.up();
  await expect(heightDivider).toHaveAttribute('aria-valuenow', String(clippedHeightPx));
  await expect
    .poll(async () => {
      const row = trackName.locator('xpath=ancestor::*[@data-track-gutter-row]').first();
      return Math.round((await row.boundingBox())?.height ?? 0);
    })
    .toBe(clippedHeightPx);
  await expect(trackName).toHaveAttribute('data-name-layout', 'single-line');

  await trackName.hover();
  const clippedNameTooltip = page.getByRole('tooltip');
  await expect(clippedNameTooltip).toHaveText(settingsTrack.label);
  const clippedTooltipGeometry = await Promise.all([
    trackName.boundingBox(),
    clippedNameTooltip.boundingBox(),
    narrowGutter.boundingBox(),
  ]);
  const [clippedNameBounds, clippedTooltipBounds, clippedGutterBounds] = clippedTooltipGeometry;
  if (!clippedNameBounds || !clippedTooltipBounds || !clippedGutterBounds) {
    throw new Error('Clipped track-name tooltip has no screen geometry.');
  }
  expect(Math.abs(clippedTooltipBounds.x - clippedNameBounds.x)).toBeLessThanOrEqual(1);
  expect(clippedTooltipBounds.x).toBeGreaterThanOrEqual(clippedGutterBounds.x);
  expect(clippedTooltipBounds.y + clippedTooltipBounds.height).toBeLessThanOrEqual(
    clippedNameBounds.y
  );

  await settingsButton.click();
  const panel = page.getByRole('region', { name: `Settings for ${settingsTrack.label}` });
  await expect(panel).toBeVisible();
  await expect(
    page.getByLabel(`Track height for ${settingsTrack.label}`, { exact: true })
  ).toHaveValue(String(clippedHeightPx));
  await capture(page, '07-track-height-divider-and-toolbar.png');
  const unconstrained = await panel.evaluate((element) => {
    const panelRect = element.getBoundingClientRect();
    const gutterRect = document
      .querySelector<HTMLElement>('[data-testid="track-gutter"]')!
      .getBoundingClientRect();
    return {
      panelTop: panelRect.top,
      panelBottom: panelRect.bottom,
      panelHeight: panelRect.height,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      gutterTop: gutterRect.top,
      gutterBottom: gutterRect.bottom,
    };
  });
  expect(unconstrained.panelHeight).toBeGreaterThan(224);
  expect((await panel.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(244);
  expect(unconstrained.clientHeight).toBe(unconstrained.scrollHeight);
  expect(unconstrained.panelTop).toBeGreaterThanOrEqual(unconstrained.gutterTop + 26);
  expect(unconstrained.panelBottom).toBeLessThanOrEqual(unconstrained.gutterBottom);

  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+Z`);
  await expect(heightDivider).toHaveAttribute('aria-valuenow', String(settingsTrack.heightPx));
  await page.keyboard.press(`${modifier}+Shift+Z`);
  await expect(heightDivider).toHaveAttribute('aria-valuenow', String(clippedHeightPx));
  await page.keyboard.press(`${modifier}+Z`);
  await expect(heightDivider).toHaveAttribute('aria-valuenow', String(settingsTrack.heightPx));
  await page.getByLabel(`Open settings for ${settingsTrack.label}`).click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  const removableTrack = tracks[2];
  const removableCheckbox = page.getByRole('checkbox', {
    name: `Show ${removableTrack.label}`,
  });
  await page.getByRole('button', { name: `Remove ${removableTrack.label}` }).click();
  const confirmation = page.getByTestId('confirm-dialog');
  await expect(confirmation).toContainText('Remove track?');
  await expect(confirmation).toContainText(
    `Are you sure you want to remove “${removableTrack.label}” from this view?`
  );
  await expect(removableCheckbox).toBeChecked();
  await capture(page, '08-track-removal-confirmation.png');

  await page.keyboard.press('Enter');
  await expect(confirmation).toHaveCount(0);
  await expect(removableCheckbox).toBeChecked();
  await page.getByRole('button', { name: `Remove ${removableTrack.label}` }).click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(removableCheckbox).toHaveCount(0);

  await page.keyboard.press(`${modifier}+Z`);
  await expect(removableCheckbox).toBeChecked();
  await page.keyboard.press(`${modifier}+Shift+Z`);
  await expect(removableCheckbox).toHaveCount(0);

  await clickNativeEditMenu(electronApp, 'Undo');
  await expect(removableCheckbox).toBeChecked();
  await clickNativeEditMenu(electronApp, 'Redo');
  await expect(removableCheckbox).toHaveCount(0);
  await page.keyboard.press(`${modifier}+Z`);
  await expect(removableCheckbox).toBeChecked();

  const readInteractionState = () =>
    page.evaluate(() => {
      const runtime = window as unknown as {
        __webglRenderer?: {
          getPresentedTrackScrollReceipt?: () => { trackScrollTop: number } | null;
          canScrollTracksVertically?: () => boolean;
        };
        __webglState?: { viewportRange?: readonly [number, number] };
      };
      return {
        trackScrollTop:
          runtime.__webglRenderer?.getPresentedTrackScrollReceipt?.()?.trackScrollTop ?? null,
        trackStackScrollable: runtime.__webglRenderer?.canScrollTracksVertically?.() ?? false,
        viewportRange: runtime.__webglState?.viewportRange ?? null,
      };
    });

  const originalMinimumSize = await electronApp.evaluate(({ BrowserWindow }) => {
    const ownerWindow = BrowserWindow.getAllWindows()[0];
    if (!ownerWindow) throw new Error('Electron content window is unavailable.');
    const minimum = ownerWindow.getMinimumSize();
    ownerWindow.setMinimumSize(minimum[0], 0);
    return minimum;
  });
  await setElectronContentSize(page, electronApp, 1200, 480);
  const gutter = page.getByTestId('track-gutter');
  await expect
    .poll(async () => (await gutter.boundingBox())?.height ?? Number.POSITIVE_INFINITY)
    .toBeLessThan(500);
  const overflowTrack = tracks[0];
  const setOverflowTrackHeight = async (height: number) => {
    await page.getByLabel(`Open settings for ${overflowTrack.label}`).click();
    const input = page.getByLabel(`Track height for ${overflowTrack.label}`, { exact: true });
    await input.fill(String(height));
    await input.press('Enter');
    await expect(input).toHaveValue(String(height));
    await page.keyboard.press('Escape');
    const row = gutter.locator('[data-track-gutter-row]').filter({
      has: page.getByLabel(`Open settings for ${overflowTrack.label}`),
    });
    await expect.poll(async () => (await row.boundingBox())?.height ?? 0).toBe(height);
    await expect
      .poll(() =>
        gutter
          .locator('[data-track-gutter-row]')
          .evaluateAll(
            (rows) =>
              rows
                .flatMap((element) => element.getAnimations())
                .filter((animation) => animation.pending || animation.playState === 'running')
                .length
          )
      )
      .toBe(0);
  };
  const scrollTrackStackBy = (deltaY: number) =>
    page.evaluate((deltaY) => {
      const runtime = window as unknown as {
        __webglRenderer?: { scrollTracksBy?: (deltaY: number) => boolean };
        __webglRequestRender?: () => void;
      };
      if (!runtime.__webglRenderer?.scrollTracksBy) {
        throw new Error('Indexed genome renderer has no track stack scroll.');
      }
      runtime.__webglRenderer.scrollTracksBy(deltaY);
      runtime.__webglRequestRender?.();
    }, deltaY);
  const gutterBox = await gutter.boundingBox();
  if (!gutterBox) throw new Error('Track gutter has no screen bounds.');
  console.log('[track-scroll-setup]', JSON.stringify(await readInteractionState()));
  await setOverflowTrackHeight(Math.ceil(gutterBox.height));
  await expect.poll(async () => (await readInteractionState()).trackStackScrollable).toBe(true);
  const beforeTrackScroll = await readInteractionState();

  const bottomTrack = tracks[tracks.length - 1];
  const bottomSettingsButton = page.getByLabel(`Open settings for ${bottomTrack.label}`);
  await scrollTrackStackBy(-10_000);
  await expect.poll(async () => (await readInteractionState()).trackScrollTop).toBe(0);
  const resetGutterBox = await gutter.boundingBox();
  const resetBottomButtonBox = await bottomSettingsButton.boundingBox();
  const addTrackRowBox = await page.getByTestId('track-gutter-add-row').boundingBox();
  if (!resetGutterBox || !resetBottomButtonBox) {
    throw new Error('Bottom-row settings trigger has no screen bounds.');
  }
  const targetTriggerBottom = addTrackRowBox?.y ?? resetGutterBox.y + resetGutterBox.height;
  const scrollToBottomTrigger = Math.max(
    0,
    resetBottomButtonBox.y + resetBottomButtonBox.height - targetTriggerBottom
  );
  if (scrollToBottomTrigger > 0) await scrollTrackStackBy(scrollToBottomTrigger);
  try {
    await expect
      .poll(async () => {
        const bounds = await bottomSettingsButton.boundingBox();
        return bounds ? bounds.y + bounds.height : Number.POSITIVE_INFINITY;
      })
      .toBeLessThanOrEqual(targetTriggerBottom + 1);
  } catch (error) {
    console.error(
      '[track-scroll-to-bottom-diagnostic]',
      JSON.stringify({
        scrollToBottomTrigger,
        targetTriggerBottom,
        state: await readInteractionState(),
        geometry: await page.evaluate(() => {
          const renderer = (
            window as unknown as { __webglRenderer?: { getRendererDebugSnapshot?: () => unknown } }
          ).__webglRenderer;
          return {
            viewport: { width: window.innerWidth, height: window.innerHeight },
            gutter: document
              .querySelector('[data-testid="track-gutter"]')
              ?.getBoundingClientRect()
              .toJSON(),
            canvasHost: document
              .querySelector('[data-testid="indexed-genome-canvas-host"]')
              ?.getBoundingClientRect()
              .toJSON(),
            canvas: document.querySelector('canvas')?.getBoundingClientRect().toJSON(),
            renderer: renderer?.getRendererDebugSnapshot?.(),
          };
        }),
      })
    );
    throw error;
  }
  await bottomSettingsButton.click();
  const upwardPanel = page.getByRole('region', { name: `Settings for ${bottomTrack.label}` });
  await expect(upwardPanel).toHaveAttribute('data-placement', 'up');
  const constrained = await upwardPanel.evaluate((element) => {
    const panelRect = element.getBoundingClientRect();
    const gutterRect = document
      .querySelector<HTMLElement>('[data-testid="track-gutter"]')!
      .getBoundingClientRect();
    return {
      panelTop: panelRect.top,
      panelBottom: panelRect.bottom,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      gutterTop: gutterRect.top,
      gutterBottom: gutterRect.bottom,
    };
  });
  expect(constrained.panelTop).toBeGreaterThanOrEqual(constrained.gutterTop + 26);
  expect(constrained.panelBottom).toBeLessThanOrEqual(constrained.gutterBottom);
  expect(constrained.clientHeight).toBeLessThan(constrained.scrollHeight);
  await page.keyboard.press('Escape');

  await scrollTrackStackBy(-10_000);
  await expect.poll(async () => (await readInteractionState()).trackScrollTop).toBe(0);
  await setOverflowTrackHeight(overflowTrack.heightPx);

  const originalStart = beforeTrackScroll.viewportRange?.[0];
  const originalEnd = beforeTrackScroll.viewportRange?.[1];
  if (originalStart === undefined || originalEnd === undefined) {
    throw new Error('Indexed genome viewport is unavailable.');
  }
  const restoreSavedViewport = async () => {
    const savedViewport = POWNALL_FIGURE_4N_COMPOSITION.viewport;
    const restored = await callToolResult<{
      ok: true;
      chrom: string;
      start0: number;
      end0: number;
    }>(client, 'set_indexed_current_view', {
      chrom: savedViewport.chrom,
      start0: savedViewport.start0,
      end0: savedViewport.end0,
    });
    expect(restored).toMatchObject({
      ok: true,
      chrom: savedViewport.chrom,
      start0: savedViewport.start0,
      end0: savedViewport.end0,
    });
  };
  await restoreSavedViewport();
  await expect
    .poll(async () => (await readInteractionState()).viewportRange)
    .toEqual(beforeTrackScroll.viewportRange);
  await setElectronContentSize(page, electronApp, 1680, 1200);
  await electronApp.evaluate(({ BrowserWindow }, minimum) => {
    BrowserWindow.getAllWindows()[0]?.setMinimumSize(minimum[0], minimum[1]);
  }, originalMinimumSize);
  await expect.poll(async () => (await gutter.boundingBox())?.height ?? 0).toBeGreaterThan(800);
  await expect.poll(async () => (await readInteractionState()).trackScrollTop).toBe(0);
  await restoreSavedViewport();
  await expect
    .poll(async () => (await readInteractionState()).viewportRange)
    .toEqual(beforeTrackScroll.viewportRange);
}

async function setElectronContentSize(
  page: Page,
  electronApp: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  const appliedSize = await electronApp.evaluate(
    ({ BrowserWindow, screen }, size) => {
      const ownerWindow = BrowserWindow.getAllWindows()[0];
      if (!ownerWindow) throw new Error('Electron content window is unavailable.');
      if (process.platform !== 'darwin') {
        ownerWindow.setContentSize(size.width, size.height);
        return size;
      }
      const bounds = ownerWindow.getBounds();
      const [contentWidth, contentHeight] = ownerWindow.getContentSize();
      const workArea = screen.getDisplayMatching(bounds).workArea;
      const availableWidth = workArea.width - (bounds.width - contentWidth);
      const availableHeight = workArea.height - (bounds.height - contentHeight);
      const applied = {
        width: Math.min(size.width, availableWidth),
        height: Math.min(size.height, availableHeight),
      };
      ownerWindow.setContentSize(applied.width, applied.height);
      return applied;
    },
    { width, height }
  );
  await expect
    .poll(() => page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })))
    .toEqual(appliedSize);
}

async function clickNativeEditMenu(
  electronApp: ElectronApplication,
  label: 'Undo' | 'Redo'
): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow, Menu }, itemLabel) => {
    const edit = Menu.getApplicationMenu()?.items.find((item) => item.label === 'Edit');
    const item = edit?.submenu?.items.find((candidate) => candidate.label === itemLabel);
    const ownerWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!item?.click || !ownerWindow) throw new Error(`Native Edit → ${itemLabel} is unavailable.`);
    item.click(item, ownerWindow, { triggeredByAccelerator: false });
  }, label);
}

async function currentTrackId(page: Page, url: string): Promise<string> {
  const assemblyId = await page.evaluate(() => {
    const renderer = (window as unknown as { __webglRenderer?: { assembly?: { id?: string } } })
      .__webglRenderer;
    return renderer?.assembly?.id ?? null;
  });
  if (!assemblyId) throw new Error('The indexed renderer has no assembly identity.');
  return createIndexedBbiTrackId({ assemblyId, source: { kind: 'url', url } });
}

async function setTrackColor(page: Page, label: string, color: string): Promise<void> {
  const control = page.getByRole('button', { name: `Color for ${label}` });
  await control.click();
  const dialog = page.getByRole('dialog', { name: `Color picker for ${label}` });
  await expect(dialog).toBeVisible();
  const hexInput = page.getByLabel(`Hex color for ${label}`);
  await hexInput.fill(color);
  await hexInput.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(control).toHaveAttribute('data-color', color.toLowerCase());
}

async function readTrackSmoothing(page: Page, trackId: string): Promise<number | null> {
  return page.evaluate((id) => {
    const diagnostics = (
      window as unknown as {
        __webglRenderer?: {
          getTrackDiagnostics?: (
            candidateTrackId: string
          ) => { smoothingSigmaBins?: number } | null;
        };
      }
    ).__webglRenderer?.getTrackDiagnostics?.(id);
    return diagnostics?.smoothingSigmaBins ?? null;
  }, trackId);
}

async function openCatalogReferenceShell(
  page: Page,
  workspaceRoot: string,
  id: string,
  identity: string
): Promise<void> {
  const definition = HOSTED_REFERENCE_CATALOG_V1.find((candidate) => candidate.id === id);
  if (!definition) throw new Error(`Missing hosted-reference catalog definition for ${id}.`);
  const assembly = {
    assemblyId: definition.id,
    displayName: definition.name,
    organism: definition.organism,
    taxId: definition.taxId,
    assembly: definition.assembly,
    chromosomes: definition.contigs.map((contig) => {
      const manifest = {
        chrom: contig.chrom,
        fastaPath: `${workspaceRoot}/not-materialized/${contig.chrom}.fa`,
        faiPath: `${workspaceRoot}/not-materialized/${contig.chrom}.fa.fai`,
        gffPath: null,
        tbiPath: null,
        length: contig.lengthBp,
        circular: contig.circular,
      };
      return {
        chrom: contig.chrom,
        displayName: contig.displayName,
        length: contig.lengthBp,
        manifest,
        role: contig.role,
        aliases: contig.aliases,
        circular: contig.circular,
        cytobandId: contig.cytobandId,
      };
    }),
  };
  await page.evaluate(
    ({ assemblyFixture, root }) => {
      type CanvasStore = {
        openTab(panelId: string, tab: Record<string, unknown>): string;
      };
      const store = (
        window as unknown as {
          __test?: { getCanvasStore?: () => CanvasStore };
        }
      ).__test?.getCanvasStore?.();
      if (!store) throw new Error('Canvas scenario bridge is unavailable.');
      const anchor = assemblyFixture.chromosomes[0];
      if (!anchor) throw new Error(`Catalog assembly ${assemblyFixture.assemblyId} has no anchor.`);
      const documentId = `e2e:assembly:${assemblyFixture.assemblyId}:track-composition`;
      store.openTab('main', {
        type: 'sequence',
        entityId: documentId,
        label: assemblyFixture.displayName,
        loadStatus: 'indexed-pending',
        sequenceDocument: { kind: 'indexed-sequence', documentId },
        indexedGenome: {
          sourcePath: anchor.manifest.fastaPath,
          workspaceRoot: root,
          sourceExt: '.fa',
          chrom: anchor.chrom,
          manifest: anchor.manifest,
          metadata: {
            length: anchor.length,
            circular: false,
            featureCount: 0,
            annotationTypes: [],
          },
          assembly: assemblyFixture,
          assemblySourceReadiness: 'pending',
          assemblyAnnotationProductsReadiness: 'not-applicable',
          assemblySearchReadiness: 'not-applicable',
          assemblyAnnotationTrackTypes: [],
          scope: { kind: 'all' },
          bamTracks: [],
          dataTracks: [],
        },
      });
    },
    { assemblyFixture: assembly, root: workspaceRoot }
  );
  const indexedTab = page.getByTestId('indexed-genome-tab');
  await expect(indexedTab).toBeVisible({ timeout: 45_000 });
  await expect(indexedTab).toHaveAttribute('data-coordinate-ready', 'false');
  await expect(indexedTab).toHaveAttribute('data-assembly-source-readiness', 'pending');
  await expect(page.getByTestId('indexed-genome-identity')).toContainText(identity);
  await expect(page.getByTestId('track-gutter')).toBeVisible({ timeout: 45_000 });
}

async function connectMcp(
  page: Page,
  electronApp: ElectronApplication,
  name: string
): Promise<Client> {
  await waitForSidecarReady(electronApp);
  const apiUrl = await page.evaluate(() => window.electronAPI?.config?.getApiUrl?.());
  const sessionToken = await withElectronMainContextRetry(() =>
    electronApp.evaluate(() => {
      const bridge = (
        globalThis as typeof globalThis & {
          __waypointTest?: { getSidecarSessionState(): { token: string } };
        }
      ).__waypointTest;
      return bridge?.getSidecarSessionState().token ?? null;
    })
  );
  if (!apiUrl || !sessionToken) throw new Error('Electron sidecar connection is unavailable.');
  await expect
    .poll(
      async () => {
        try {
          return await fetch(`${apiUrl.replace(/\/+$/, '')}/health`).then(
            (response) => response.ok
          );
        } catch {
          return false;
        }
      },
      {
        timeout: 45_000,
        intervals: [250, 500, 1_000],
      }
    )
    .toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const getLaunch = (
            window as unknown as {
              electronAPI?: { agentSdk?: { getMcpBridgeLaunchForTest?: () => Promise<unknown> } };
            }
          ).electronAPI?.agentSdk?.getMcpBridgeLaunchForTest;
          return getLaunch ? Boolean(await getLaunch()) : false;
        }),
      { timeout: 30_000, intervals: [100, 250, 500] }
    )
    .toBe(true);
  const client = new Client({ name, version: '0.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  return client;
}

async function waitForSidecarReady(electronApp: ElectronApplication): Promise<void> {
  await expect
    .poll(
      () =>
        withElectronMainContextRetry(() =>
          electronApp.evaluate(() => {
            const bridge = (
              globalThis as typeof globalThis & {
                __waypointTest?: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest;
            return bridge?.getSidecarSessionState().state ?? 'unavailable';
          })
        ),
      { timeout: 45_000, intervals: [250, 500, 1_000] }
    )
    .toBe('ready');
}

// The bridge pages tools/list, so collect every page before looking for a tool.
async function listAllTools(
  client: Client
): Promise<Awaited<ReturnType<Client['listTools']>>['tools']> {
  const tools: Awaited<ReturnType<Client['listTools']>>['tools'] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

async function callToolResult<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect((response as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: T } }).structuredContent.result;
}

async function capture(page: Page, filename: string): Promise<void> {
  if (!SHOWCASE_DIR) return;
  mkdirSync(SHOWCASE_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOWCASE_DIR, filename) });
}
