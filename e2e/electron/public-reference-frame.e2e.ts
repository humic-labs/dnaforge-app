// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseGenBankFull, type Annotation } from '@waypoint/sequence-utils';
import { expect, openSequenceDocument, type Page } from './electron-fixtures';
import { historicalAcceptanceTest as test } from './helpers/historical-acceptance';

const PUBLIC_REFERENCE = resolve(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb');
const PUBLIC_FILE_SHA256 = '1845388058a8065a101795172019d0369340e64631485bf85fc2a3b84011868d';
const FRAME_DNA_SHA256 = '8fec98bb66e9bea40b3baa0925b09af0035595b16a30444784b1bc7d888a77b3';

type ScenarioBridge = {
  applyScenarioDev: (scenario: unknown) => void | Promise<void>;
  cdsExtensionIncompleteCdsScenario: () => unknown;
  cdsExtensionOriginSpanScenario: () => unknown;
};

const subjects = [
  {
    factory: 'cdsExtensionIncompleteCdsScenario',
    feature: 'AmpR (clipped)',
    bounds: [1314, 2111],
  },
  {
    factory: 'cdsExtensionOriginSpanScenario',
    feature: 'origin runner',
    bounds: [2569, 2686],
  },
] as const;

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function annotationCoordinates(annotations: readonly Annotation[]) {
  return annotations.map(({ name, type, start, end, direction, segments }) => ({
    name,
    type,
    start,
    end,
    direction,
    segments: segments ?? null,
  }));
}

function genbankFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const path = join(root, entry.name);
    return entry.isDirectory()
      ? genbankFiles(path)
      : entry.isFile() && path.endsWith('.gb')
        ? [path]
        : [];
  });
}

async function observedView(page: Page) {
  return page.evaluate(() => {
    const loaded = window.__test?.getLoadedSequences?.();
    const documentId = loaded?.activeDocumentId;
    if (!documentId) throw new Error('The scenario has no active native sequence document.');
    const sequence = window.__test?.getSequenceStore().sequences[documentId];
    if (!sequence) throw new Error('The active sequence is not loaded.');
    const tab = Object.values(window.__test!.getCanvasStore().panels)
      .flatMap((panel) => panel.tabs)
      .find((candidate) => candidate.entityId === documentId);
    const rendered = (window as unknown as { __webglGenome?: { sequence?: string } }).__webglGenome;
    return {
      documentId,
      label: tab?.label,
      sequence: sequence.sequence,
      annotations: sequence.annotations,
      renderedSequence: rendered?.sequence,
      roots: window.__workspaceStore.getState().folders.map((folder) => folder.path),
    };
  });
}

async function assertNativeFrame(page: Page, subject: (typeof subjects)[number]) {
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await expect
    .poll(async () => digest((await observedView(page)).renderedSequence?.toUpperCase() ?? ''))
    .toBe(FRAME_DNA_SHA256);
  const view = await observedView(page);
  expect(view.sequence).toHaveLength(2686);
  expect(digest(view.sequence.toUpperCase())).toBe(FRAME_DNA_SHA256);
  const roots = view.roots.filter((root) => root.includes('/managed-workspaces/'));
  expect(roots.length).toBeGreaterThan(0);
  const candidates = [...new Set(roots.flatMap(genbankFiles))].filter((path) => {
    const parsed = parseGenBankFull(readFileSync(path, 'utf8'));
    return parsed.annotations.some((annotation) => annotation.name === subject.feature);
  });
  expect(candidates).toHaveLength(1);
  const path = candidates[0];
  if (!path) throw new Error('The scenario did not materialize its native GenBank source.');
  const content = readFileSync(path, 'utf8');
  const parsed = parseGenBankFull(content);
  expect(digest(parsed.sequence.toUpperCase())).toBe(FRAME_DNA_SHA256);
  expect(parsed.sequence.toUpperCase()).toBe(view.sequence.toUpperCase());
  expect(annotationCoordinates(view.annotations)).toEqual(
    annotationCoordinates(parsed.annotations)
  );
  expect(parsed.annotations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: subject.feature,
        type: 'CDS',
        start: subject.bounds[0],
        end: subject.bounds[1],
        direction: 1,
      }),
      expect.objectContaining({
        name: 'lacZ-alpha',
        type: 'CDS',
        start: 615,
        end: 938,
        direction: 1,
      }),
    ])
  );
  return { path, content, view, dnaSha256: digest(parsed.sequence.toUpperCase()) };
}

test('public reference frame survives native DevPanel activation and reopen', async ({
  page,
  relaunchElectron,
}, info) => {
  test.setTimeout(240_000);
  const originalPublicBytes = readFileSync(PUBLIC_REFERENCE, 'utf8');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Reflect.set(window, '__webglExposeForTests', true);
  });
  await page.evaluate(() => Reflect.set(window, '__webglExposeForTests', true));
  const observations = [];
  let last: Awaited<ReturnType<typeof assertNativeFrame>> | undefined;
  for (const subject of subjects) {
    await page.waitForFunction((factory) => {
      const scenarios = (window as unknown as { __scenarios?: ScenarioBridge }).__scenarios;
      return (
        typeof scenarios?.applyScenarioDev === 'function' &&
        typeof scenarios[factory] === 'function'
      );
    }, subject.factory);
    const action = await page.evaluate(async (factory) => {
      try {
        const scenarios = (window as unknown as { __scenarios: ScenarioBridge }).__scenarios;
        await scenarios.applyScenarioDev(scenarios[factory]());
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }, subject.factory);
    await info.attach(`${subject.factory}-native-action`, {
      body: JSON.stringify(action),
      contentType: 'application/json',
    });
    expect(
      action,
      'the ordinary DevPanel scenario action must materialize the public reference'
    ).toEqual({ ok: true });
    last = await assertNativeFrame(page, subject);
    observations.push({ factory: subject.factory, ...last });
    await info.attach(`${subject.factory}-native-view`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    if (!last.view.label) throw new Error('The native sequence tab has no visible label.');
    await page.getByRole('button', { name: `Close ${last.view.label}`, exact: true }).click();
    await openSequenceDocument(page, last.path);
    expect((await assertNativeFrame(page, subject)).content).toBe(last.content);
  }
  if (!last) throw new Error('No native reference was materialized.');
  const sourcePath = last.path;
  const workspaceRoot = last.view.roots.find(
    (root) => root.includes('/managed-workspaces/') && sourcePath.startsWith(`${root}/`)
  );
  if (!workspaceRoot) throw new Error('The saved reference has no managed workspace root.');
  const restarted = await relaunchElectron(workspaceRoot);
  restarted.on('pageerror', (error) => errors.push(error.message));
  await restarted.evaluate(() => Reflect.set(window, '__webglExposeForTests', true));
  const restoredTabClose = restarted.getByRole('button', {
    name: `Close ${last.view.label}`,
    exact: true,
  });
  if (await restoredTabClose.count()) await restoredTabClose.click();
  await openSequenceDocument(restarted, last.path);
  expect((await assertNativeFrame(restarted, subjects[1])).content).toBe(last.content);
  expect(readFileSync(PUBLIC_REFERENCE, 'utf8')).toBe(originalPublicBytes);
  expect(digest(originalPublicBytes)).toBe(PUBLIC_FILE_SHA256);
  expect(errors).toEqual([]);
  await info.attach('native-public-reference-frame-observations', {
    body: JSON.stringify({ originalPublicSha256: digest(originalPublicBytes), observations }),
    contentType: 'application/json',
  });
  await info.attach('after-native-reference-restart', {
    body: await restarted.screenshot(),
    contentType: 'image/png',
  });
});
