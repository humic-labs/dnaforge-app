// @electron-lane linux
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { constants, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { TrackViewsBridge } from '../../apps/desktop/src/shared/track-view';
import { INTERNAL_TRACK_FIXTURES } from '../../apps/desktop/src/shared/internal-track-fixtures';
import {
  test,
  expect,
  fileTreeItemByName,
  openSequenceDocument,
  type ElectronTestFixtures,
} from './electron-fixtures';
import { createNcbiDatasetsReferenceFixture } from './custom-reference-import/fixtures';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import {
  INTERNAL_TRACK_FIXTURES_SKIP_REASON,
  internalTrackFixturesPresent,
} from './helpers/internal-track-fixtures-present';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

import {
  foregroundNotes,
  openSavedTrackView,
  prepareTrackJourney,
  trackQuitCases,
} from './helpers/quit-track-view';
import { expectCleanRelaunch, saveOnQuit } from './helpers/quit-and-relaunch';

type Runtime = Window & {
  electronAPI: { trackViews: TrackViewsBridge };
  __test: {
    setWorkspaceFoldersForTest(paths: string[]): Promise<void>;
    getCanvasStore(): {
      panels: Record<
        string,
        {
          activeTabId: string | null;
          tabs: Array<{
            id: string;
            entityId: string;
            isDirty?: boolean;
            indexedGenome?: { scope?: unknown };
          }>;
        }
      >;
    };
  };
  __ucscTrackDebug?: {
    status: string;
    trackIds: string[];
    recordCounts: Record<string, number>;
    recoveringTrackIds?: string[];
  };
};

async function signalsReady(page: Page, viewId: string) {
  await expect
    .poll(
      () =>
        page.evaluate((viewId) => {
          const panels = Object.values((window as Runtime).__test.getCanvasStore().panels);
          if (
            !panels.some((panel) =>
              panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === viewId)
            )
          )
            return false;
          const debug = (window as Runtime).__ucscTrackDebug;
          return (
            debug?.status === 'ready' &&
            debug.trackIds.length === 4 &&
            debug.trackIds.every((id) => debug.recordCounts[id] > 0) &&
            !debug.recoveringTrackIds?.length
          );
        }, viewId),
      { timeout: 90_000 }
    )
    .toBe(true);
}

async function stageLegacyTrackSession(
  app: ElectronApplication,
  url: string,
  payload: string,
  viewId: string
) {
  return app.evaluate(
    async ({ app, BrowserWindow, WebContentsView }, { url, payload, viewId }) => {
      await app.whenReady();
      if (BrowserWindow.getAllWindows().length)
        throw new Error('The profile still has a live application window.');
      const readCanvas = async (replacement?: string): Promise<string> => {
        const probe = new WebContentsView({ webPreferences: { javascript: false, sandbox: true } });
        const contents = probe.webContents;
        try {
          await contents.loadURL(url);
          const client = contents.debugger;
          client.attach();
          await client.sendCommand('DOMStorage.enable');
          const { frameTree } = await client.sendCommand('Page.getFrameTree');
          const { storageKey } = await client.sendCommand('Storage.getStorageKeyForFrame', {
            frameId: frameTree.frame.id,
          });
          const storageId = { storageKey, isLocalStorage: true };
          const { entries } = await client.sendCommand('DOMStorage.getDOMStorageItems', {
            storageId,
          });
          const key = 'waypoint-desktop-canvas';
          const raw = (entries as string[][]).find(([name]) => name === key)?.[1];
          if (!raw || !raw.includes(viewId))
            throw new Error('The closed profile did not contain the saved Track View.');
          if (replacement !== undefined && replacement !== raw) {
            await client.sendCommand('DOMStorage.setDOMStorageItem', {
              storageId,
              key,
              value: replacement,
            });
            contents.session.flushStorageData();
          }
          return raw;
        } finally {
          if (!contents.isDestroyed()) {
            if (contents.debugger.isAttached()) contents.debugger.detach();
            contents.close();
          }
        }
      };
      const before = await readCanvas(payload);
      const after = await readCanvas();
      return { before, after };
    },
    { url, payload, viewId }
  );
}

async function savedViews(page: Page) {
  const library = page.getByRole('region', { name: 'Reference genome library' });
  if (!(await library.isVisible())) await page.getByTestId('reference-picker-open').click();
  await expect(library).toBeVisible();
  await page.getByTestId('reference-library-search').fill('');
  const saved = page.getByTestId('saved-track-views');
  await expect(saved).toBeVisible();
  return saved;
}

test.describe(() => {
  test.use({ sidecarOwnership: 'electron' });
  test.skip(!internalTrackFixturesPresent, INTERNAL_TRACK_FIXTURES_SKIP_REASON);
  test(
    'saved Track views resolve pointers, recover removed-checkout data, and retain signals after restart',
    recoverSavedTrackView
  );
});

async function recoverSavedTrackView({
  page,
  electronApp,
  userDataProfile,
  workspace,
  relaunchElectron,
}: ElectronTestFixtures) {
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const previousDirectory = await electronApp.evaluate(() => process.cwd());
  const fixtureRoot = await mkdtemp(join(userDataProfile.path, 'track-inputs-'));
  try {
    execFileSync('git', ['init', '--quiet', fixtureRoot]);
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
    expect(await page.evaluate(() => window.electronAPI.path.projectRoot())).toBe(fixtureRoot);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+.' : 'Control+Shift+.');
    await page.getByLabel('Filter scenarios').fill('Pownall Figure 4N');
    await page.getByTestId('devpanel-pownall-2023-figure-4n-klf17').focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('tab', { name: 'Pownall 2023 — Figure 4N recreation' })
    ).toBeVisible({
      timeout: 90_000,
    });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await signalsReady(page, 'track-view-pownall-2023-figure-4n');
  } finally {
    await electronApp.evaluate((_electron, path) => process.chdir(path), previousDirectory);
    await rm(fixtureRoot, { recursive: true, force: true });
  }
  const original = await page.evaluate(() =>
    (window as Runtime).electronAPI.trackViews.read('track-view-pownall-2023-figure-4n')
  );
  expect(
    original.document.dataTracks
      .map(({ source }) => (source.input?.kind === 'path' ? source.input.path : null))
      .sort()
  ).toEqual(
    Object.values(INTERNAL_TRACK_FIXTURES)
      .map(({ sha256, relativePath }) =>
        join(userDataProfile.path, 'Track assets', sha256, basename(relativePath))
      )
      .sort()
  );
  for (const track of original.document.dataTracks) {
    expect(track.source.input?.kind).toBe('path');
    expect(
      track.source.input && 'path' in track.source.input ? track.source.input.path : ''
    ).toContain('/Track assets/');
    expect(track.source.provenance.devScenarioFixture).toBeUndefined();
  }
  const legacyId = 'track-view-legacy-recovery-0001';
  const relativePaths = Object.values(INTERNAL_TRACK_FIXTURES).map(
    (fixture) => fixture.relativePath
  );
  await page.evaluate(
    async ({ original, root, legacyId, relativePaths }) => {
      const runtime = window as Runtime;
      for (let index = 0; index < 4; index++) {
        const legacy = index === 0;
        const document = {
          ...original.document,
          id: legacy ? legacyId : `track-view-sidebar-copy-000${index}`,
          name: legacy ? 'Legacy Figure 4N recovery' : `Research view ${index}`,
          dataTracks: legacy
            ? original.document.dataTracks.map((track, sourceIndex) => {
                const { request: _request, admittedAt: _admittedAt, ...source } = track.source;
                const path = `/removed-checkout/${relativePaths[sourceIndex]}`;
                return {
                  ...track,
                  source: {
                    ...source,
                    admissionVersion: 1,
                    fingerprint: `legacy-fixture:${path}`,
                    uri: `file://${path}`,
                    input: { kind: 'path', path },
                    provenance: { ...source.provenance, devScenarioFixture: true },
                  },
                };
              })
            : original.document.dataTracks,
        };
        await runtime.electronAPI.trackViews.save({
          document,
          expectedRevision: null,
          destination: {
            workspaceRoot: root,
            path: `${root}/Research ${index}.dnaforge-track-view.json`,
          },
        });
      }
    },
    { original, root: workspace.dir, legacyId, relativePaths }
  );
  await mountRendererWorkspace(page, workspace.dir);
  const library = await savedViews(page);
  await expect(library.locator('[data-testid^="saved-track-view-"]')).toHaveCount(5);
  await expect(library).not.toContainText('.location.json');
  await library.getByTestId(`saved-track-view-${legacyId}`).click();
  await signalsReady(page, legacyId);
  const recovered = await page.evaluate(
    (id) => (window as Runtime).electronAPI.trackViews.read(id),
    legacyId
  );
  expect(recovered.document.id).toBe(legacyId);
  expect(recovered.document.reference).toEqual(original.document.reference);
  expect(recovered.document.viewport).toEqual(original.document.viewport);
  for (const [index, track] of recovered.document.dataTracks.entries()) {
    const { source: _newSource, ...presentation } = track;
    const { source: _oldSource, ...expected } = original.document.dataTracks[index];
    expect(presentation).toEqual(expected);
    expect(
      track.source.input && 'path' in track.source.input ? track.source.input.path : ''
    ).toContain('/Track assets/');
    expect(track.source.provenance.devScenarioFixture).toBeUndefined();
  }
  await test.info().attach('recovered-native-track-view', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const missingId = 'track-view-local-relink-0001';
  const missingPath = `${workspace.dir}/missing-signal.bw`;
  await page.evaluate(
    async ({ recovered, missingId, missingPath, root }) => {
      const { portableReference: _portableReference, ...legacyDocument } = recovered.document;
      const document = {
        ...legacyDocument,
        id: missingId,
        name: 'Relocate local signal',
        dataTracks: recovered.document.dataTracks.map((track, index) => {
          if (index !== 0) return track;
          const { request: _request, admittedAt: _admittedAt, ...source } = track.source;
          return {
            ...track,
            source: {
              ...source,
              admissionVersion: 1,
              fingerprint: 'missing-local-test-source',
              uri: `file://${missingPath}`,
              input: { kind: 'path', path: missingPath },
            },
          };
        }),
      };
      await (window as Runtime).electronAPI.trackViews.save({
        document,
        expectedRevision: null,
        destination: {
          workspaceRoot: root,
          path: `${root}/Relocate local signal.dnaforge-track-view.json`,
        },
      });
      window.dispatchEvent(new Event('dnaforge:track-view-library-changed'));
    },
    { recovered, missingId, missingPath, root: workspace.dir }
  );
  await (await savedViews(page)).getByTestId(`saved-track-view-${missingId}`).click();
  const firstTrack = recovered.document.dataTracks[0];
  const locate = page.getByRole('button', {
    name: `Locate file for ${firstTrack.label}`,
    exact: true,
  });
  await expect(locate).toBeVisible();
  await expect(page.getByTestId(`ucsc-track-stream-error-${firstTrack.trackId}`)).toContainText(
    'local track file is missing or unavailable'
  );
  await expect(page.getByTestId(`ucsc-track-stream-recovering-${firstTrack.trackId}`)).toHaveCount(
    0
  );
  await installOpenDialogQueue(electronApp, [[workspace.gbFile]]);
  await locate.click();
  await expect(
    page.getByTestId('toast-error').filter({ hasText: 'This file could not be used for the track' })
  ).toBeVisible();
  await expect(locate).toBeEnabled();
  const unchanged = await page.evaluate(
    (id) => (window as Runtime).electronAPI.trackViews.read(id),
    missingId
  );
  expect(unchanged.document.dataTracks[0].source.input).toEqual({
    kind: 'path',
    path: missingPath,
  });
  const source = firstTrack.source.input;
  if (!source || source.kind !== 'path')
    throw new Error('The retained signal must be a local file.');
  await installOpenDialogQueue(electronApp, [[source.path]]);
  await locate.click();
  await signalsReady(page, missingId);
  await restoreOpenDialog(electronApp);
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(
            (id) => (window as Runtime).electronAPI.trackViews.read(id),
            missingId
          )
        ).document.dataTracks[0].source.input
    )
    .toEqual({ kind: 'path', path: source.path });
  const savedRelink = await page.evaluate(
    (id) => (window as Runtime).electronAPI.trackViews.read(id),
    missingId
  );
  for (const [index, track] of savedRelink.document.dataTracks.entries()) {
    const { source: _source, ...presentation } = track;
    const { source: _expectedSource, ...expected } = recovered.document.dataTracks[index];
    expect(presentation).toEqual(expected);
  }
  await test
    .info()
    .attach('local-source-relinked', { body: await page.screenshot(), contentType: 'image/png' });
  const restarted = await relaunchElectron();
  restarted.on('pageerror', (error) => pageErrors.push(error.message));
  await restarted.getByRole('tab', { name: 'Relocate local signal' }).click();
  await signalsReady(restarted, missingId);
  expect(
    await restarted.evaluate((id) => (window as Runtime).electronAPI.trackViews.read(id), legacyId)
  ).toEqual(recovered);
  await test.info().attach('recovered-after-native-restart', {
    body: await restarted.screenshot(),
    contentType: 'image/png',
  });
  expect(
    await restarted.evaluate((id) => (window as Runtime).electronAPI.trackViews.read(id), missingId)
  ).toEqual(savedRelink);
  const restoreUrl = restarted.url();
  const legacyCanvas = await restarted.evaluate(
    ({ missingId, relativePaths }) => {
      const raw = localStorage.getItem('waypoint-desktop-canvas');
      if (!raw) throw new Error('The native session has no persisted canvas.');
      const persisted = JSON.parse(raw);
      const panels = Object.values(persisted.state.panels) as Array<{
        activeTabId: string | null;
        tabs: Array<{
          id: string;
          entityId: string;
          isDirty: boolean;
          indexedGenome: { dataTracks: typeof savedRelink.document.dataTracks };
        }>;
      }>;
      const panel = panels.find((candidate) =>
        candidate.tabs.some((tab) => tab.entityId === missingId)
      );
      const tab = panel?.tabs.find((candidate) => candidate.entityId === missingId);
      if (!panel || !tab)
        throw new Error('The saved Track View is missing from the native session.');
      panel.activeTabId = tab.id;
      tab.isDirty = true;
      tab.indexedGenome.dataTracks = tab.indexedGenome.dataTracks.map((track, index) => {
        const { request: _request, admittedAt: _admittedAt, ...source } = track.source;
        const path = `/removed-checkout/${relativePaths[index]}`;
        return {
          ...track,
          label: index === 0 ? 'Unsaved signal label' : track.label,
          source: {
            ...source,
            admissionVersion: 1,
            fingerprint: `restored-legacy-fixture:${path}`,
            uri: `file://${path}`,
            input: { kind: 'path', path },
            provenance: { ...source.provenance, devScenarioFixture: true },
          },
        };
      });
      const payload = JSON.stringify(persisted);
      localStorage.setItem('waypoint-desktop-canvas', payload);
      return payload;
    },
    { missingId, relativePaths }
  );
  const storageRuntime = await relaunchElectron(undefined, 'managed');
  const stored = await stageLegacyTrackSession(storageRuntime, restoreUrl, legacyCanvas, missingId);
  for (const [stage, raw] of Object.entries(stored)) {
    await test
      .info()
      .attach(`closed-profile-canvas-${stage}`, { body: raw, contentType: 'application/json' });
  }
  const fingerprint = (raw: string) => createHash('sha256').update(raw).digest('hex');
  await test.info().attach('legacy-session-input-digests', {
    body: JSON.stringify({
      expected: fingerprint(legacyCanvas),
      before: fingerprint(stored.before),
      after: fingerprint(stored.after),
    }),
    contentType: 'application/json',
  });
  expect(fingerprint(stored.after)).toBe(fingerprint(legacyCanvas));
  const legacyTab = Object.values(
    JSON.parse(stored.after).state.panels as Record<
      string,
      {
        tabs: {
          entityId: string;
          isDirty: boolean;
          indexedGenome: { dataTracks: typeof savedRelink.document.dataTracks };
        }[];
      }
    >
  )
    .flatMap(({ tabs }) => tabs)
    .find(({ entityId }) => entityId === missingId);
  expect(legacyTab?.isDirty).toBe(true);
  expect(legacyTab?.indexedGenome.dataTracks[0]?.label).toBe('Unsaved signal label');
  expect(legacyTab?.indexedGenome.dataTracks.map(({ source }) => source.input)).toEqual(
    relativePaths.map((path) => ({ kind: 'path', path: `/removed-checkout/${path}` }))
  );
  const restoredLegacy = await relaunchElectron();
  restoredLegacy.on('pageerror', (error) => pageErrors.push(error.message));
  await signalsReady(restoredLegacy, missingId);
  await expect(
    restoredLegacy.getByRole('checkbox', { name: 'Show Unsaved signal label' })
  ).toBeChecked();
  expect(
    await restoredLegacy.evaluate(
      (id) => (window as Runtime).electronAPI.trackViews.read(id),
      missingId
    )
  ).toEqual(savedRelink);
  await test.info().attach('restored-obsolete-sources-with-unsaved-presentation', {
    body: await restoredLegacy.screenshot(),
    contentType: 'image/png',
  });
  expect(pageErrors).toEqual([]);
}

test('native Track View files retain saved chromosome scope and reopen clean', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const reference = createNcbiDatasetsReferenceFixture(workspace.dir);
  const sourceChrom = reference.contigs[1].sourceSeqId;
  const tracks = Array.from({ length: 4 }, (_, index) => {
    const path = join(workspace.dir, `Scope intervals ${index}.bed`);
    writeFileSync(path, `${sourceChrom}\t200\t300\tInterval ${index}\n`);
    return path;
  });
  await installOpenDialogQueue(electronApp, [[reference.zipPath], tracks]);
  try {
    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    await library.getByTestId('reference-import-custom').click();
    await page
      .getByRole('dialog', { name: 'Add reference' })
      .getByTestId('reference-import-browse')
      .click();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, { timeout: 120_000 });
    await page.getByTestId('track-gutter-add').click();
    const picker = page.getByRole('dialog', { name: 'Add data' });
    await picker.getByRole('tab', { name: 'Your files' }).click();
    await picker.getByTestId('add-data-files-choose').click();
    await expect(picker.getByTestId('add-bigwig-track-notice')).toContainText(
      'Added 4 data tracks.'
    );
    await picker.getByRole('button', { name: 'Close data picker' }).click();
  } finally {
    await restoreOpenDialog(electronApp);
  }
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  const save = page.getByTestId('track-view-save-dialog');
  await save.getByRole('textbox', { name: 'Track view name' }).fill('Imported reference scope');
  await save.getByRole('button', { name: 'Save Track view', exact: true }).click();
  await expect(save).toHaveCount(0);
  const original = await page.evaluate(async () => {
    const saved = (await (window as Runtime).electronAPI.trackViews.list()).views.find(
      (candidate) => candidate.document.name === 'Imported reference scope'
    );
    if (!saved) throw new Error('The imported reference view was not saved.');
    return saved;
  });
  expect(original.document.portableReference).toBeDefined();
  expect(original.document.dataTracks).toHaveLength(4);
  expect(original.document.reference.chromosomes).toHaveLength(2);
  const chrom = original.document.reference.chromosomes[1].chrom;
  const offset = original.document.reference.chromosomes[0].length;
  const copies = await page.evaluate(
    async ({ original, root, chrom, offset }) => {
      const runtime = window as Runtime;
      const results = [];
      for (const kind of ['chromosome', 'all'] as const) {
        const document = {
          ...original.document,
          id: `track-view-native-scope-${kind}`,
          name: `Saved ${kind} scope`,
          scope: kind === 'chromosome' ? { kind, chrom } : { kind },
          viewport: { start0: offset + 100, end0: offset + 800 },
        };
        results.push(
          await runtime.electronAPI.trackViews.save({
            document,
            expectedRevision: null,
            destination: {
              workspaceRoot: root,
              path: `${root}/Saved ${kind} scope.dnaforge-track-view.json`,
            },
          })
        );
      }
      await runtime.__test.setWorkspaceFoldersForTest([root]);
      return results;
    },
    { original, root: workspace.dir, chrom, offset }
  );
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  for (const saved of copies) {
    const fileName = saved.path.split('/').at(-1)!;
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(fileTreeItemByName(page, fileName).first()).toBeVisible({ timeout: 30_000 });
      await fileTreeItemByName(page, fileName).first().dblclick();
      await signalsReady(page, saved.document.id);
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const panels = Object.values((window as Runtime).__test.getCanvasStore().panels);
            const tab = panels.flatMap((panel) => panel.tabs).find((tab) => tab.entityId === id);
            return { scope: tab?.indexedGenome?.scope, dirty: tab?.isDirty };
          }, saved.document.id)
        )
        .toEqual({ scope: saved.document.scope, dirty: false });
      expect(
        await page.evaluate(
          (id) => (window as Runtime).electronAPI.trackViews.read(id),
          saved.document.id
        )
      ).toEqual(saved);
      await test.info().attach(`scope-${saved.document.scope.kind}-${attempt}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      const savedTab = page
        .getByRole('tab')
        .filter({ has: page.getByText(saved.document.name, { exact: true }) });
      await savedTab.click();
      await savedTab
        .getByRole('button', { name: `Close ${saved.document.name}`, exact: true })
        .click();
      await expect(savedTab).toHaveCount(0);
    }
  }
  expect(errors).toEqual([]);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
});

const trackQuitTest = test.extend({
  workspace: async ({ workspace }, use) => {
    writeFileSync(join(workspace.dir, foregroundNotes), 'Foreground notes');
    await use(workspace);
  },
});

for (const mode of trackQuitCases) {
  trackQuitTest(
    `application quit saves a background local BAM Track view (${mode}) and reopens both the lane and viewport`,
    async ({ electronApp, page, workspace, relaunchElectron }) => {
      test.setTimeout(240_000);
      const reopen = await prepareTrackJourney(mode, { page, electronApp, workspace });
      await saveOnQuit(electronApp, page);
      const next = await relaunchElectron();
      await reopen(next);
      await expectCleanRelaunch(next);
    }
  );
}

type ContactCamera = {
  projectionId: string;
  xStart: number;
  xEnd: number;
  yStart: number;
  yEnd: number;
};
type ContactView = {
  project: string;
  source: {
    path: string;
    sha256: string;
    xReference: { length: number };
    yReference: { length: number };
  };
  camera?: ContactCamera;
};

async function contactCamera(page: Page, viewId: string) {
  return page.evaluate((id) => {
    const panels = Object.values((window as Runtime).__test.getCanvasStore().panels);
    const active = panels.flatMap((p) =>
      p.tabs.filter((t) => t.id === p.activeTabId && t.entityId === id)
    )[0];
    return (
      (active?.indexedGenome as { contactProjection?: ContactView } | undefined)?.contactProjection
        ?.camera ?? null
    );
  }, viewId);
}

test('application quit saves a background contact Track view camera while its saved source is offline', async ({
  electronApp,
  page,
  workspace,
  userDataProfile,
  relaunchElectron,
}) => {
  test.setTimeout(240_000);
  const name = 'Contact map before quit';
  const canvas = (p: Page) => p.getByTestId('indexed-genome-webgl-map');
  await page.evaluate(() => window.__scenarios.applyDevScenarioPreset('native-contact-matrix'));
  await expect(canvas(page)).toHaveAttribute('data-projection', 'contact-matrix', {
    timeout: 90_000,
  });
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  const naming = page.getByTestId('track-view-save-dialog');
  await naming.getByRole('textbox', { name: 'Track view name' }).fill(name);
  await naming.getByRole('button', { name: 'Save Track view', exact: true }).click();
  await expect(naming).toHaveCount(0);
  const original = await page.evaluate(
    async (name) =>
      (await window.electronAPI.trackViews.list()).views.find(
        (view) => view.document.name === name
      ),
    name
  );
  if (!original) throw new Error('The saved contact map was missing from the library');
  const baseline = JSON.parse(readFileSync(original.path, 'utf8')).contactProjection as ContactView;
  const sourcePath = realpathSync(join(baseline.project, baseline.source.path));
  const fromProfile = relative(realpathSync(userDataProfile.path), sourcePath);
  expect(fromProfile.split(/[\\/]/)[0]).toBe('managed-workspaces');
  expect(createHash('sha256').update(readFileSync(sourcePath)).digest('hex')).toBe(
    baseline.source.sha256
  );
  const offlinePath = sourcePath + '.temporarily-offline';
  let camera: ContactCamera | null;
  renameSync(sourcePath, offlinePath);
  try {
    await canvas(page).locator('canvas').first().dblclick();
    await expect
      .poll(async () => {
        const camera = await contactCamera(page, original.document.id);
        return Boolean(
          camera &&
          camera.xEnd - camera.xStart < baseline.source.xReference.length &&
          camera.yEnd - camera.yStart < baseline.source.yReference.length
        );
      })
      .toBe(true);
    camera = await contactCamera(page, original.document.id);
    expect(camera).not.toEqual(baseline.camera);
    await openSequenceDocument(page, workspace.gbFile);
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await saveOnQuit(electronApp, page);
    const saved = JSON.parse(readFileSync(original.path, 'utf8'));
    expect(saved.contactProjection).toEqual({ ...baseline, camera });
    expect(saved.id).toBe(original.document.id);
  } finally {
    renameSync(offlinePath, sourcePath);
  }
  const next = await relaunchElectron(workspace.dir);
  await openSavedTrackView(next, original.document.id);
  await expect(canvas(next)).toHaveAttribute('data-projection', 'contact-matrix');
  await expect.poll(() => contactCamera(next, original.document.id)).toEqual(camera);
  await expectCleanRelaunch(next);
});
