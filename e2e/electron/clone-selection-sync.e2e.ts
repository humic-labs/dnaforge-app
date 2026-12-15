// @electron-lane linux
import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackageMembersWithRole,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('clone keyboard selection updates real markers and survives native save and reopen', async ({
  page,
  relaunchElectron,
}) => {
  const pageErrors: string[] = [];
  const watch = (target: typeof page) =>
    target.on('pageerror', (error) => pageErrors.push(error.message));
  watch(page);
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
  );
  const fixture = await page.evaluate(async () => {
    const runtime = window as unknown as DesktopTestWindow;
    const scenarios = runtime.__scenarios;
    await scenarios.applyScenarioDev(scenarios.staleAlignmentSession({ isStale: false }));
    const store = runtime.__storeRefs.verificationStore;
    const state = store.getState();
    const documentId = Object.keys(state.verificationState)[0];
    const session = state.getActiveSession(documentId);
    const first = session.tracks[0];
    const matching = {
      ...first,
      id: 'matching-clone',
      label: 'Matching clone',
      mutations: [],
      status: 'pass',
      alignment: {
        ...first.alignment,
        alignedQuery: first.alignment.alignedReference,
        identity: 100,
      },
    };
    store.getState().addTrackToSession(documentId, session.id, matching);
    const referenceTab = Object.values(runtime.__test.getCanvasStore().panels)
      .flatMap((panel: any) => panel.tabs)
      .find((tab: any) => tab.type === 'sequence' && tab.entityId === documentId);
    if (!referenceTab) throw new Error('The alignment reference tab is missing');
    return {
      documentId,
      sessionId: session.id,
      variantId: first.id,
      variantLabel: first.label,
      mutationCount: first.mutations.length,
      referencePath: state.referenceSourcePaths[documentId] as string,
      referenceLabel: referenceTab.label as string,
      workspaceRoot: runtime.__workspaceStore.getState().folders[0].path as string,
    };
  });
  expect(fixture.mutationCount).toBeGreaterThan(0);
  const referenceBefore = readFileSync(fixture.referencePath, 'utf8');
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('toolbar-alignments').click();
  const row = (target: typeof page, label: string) =>
    target.getByTestId('alignment-clone-row').filter({ hasText: label });
  const mutations = (target: typeof page) =>
    target.getByRole('listbox', { name: 'Mutations', exact: true });
  const variant = row(page, fixture.variantLabel);
  await variant.click();
  await expect(variant).toHaveAttribute('aria-selected', 'true');
  await expect(mutations(page).getByRole('option')).toHaveCount(fixture.mutationCount);
  await expect(page.getByTestId('shared-sequence-read-viewer')).toHaveAttribute(
    'data-read-lane-ids',
    `alignment-query-${fixture.variantId}`
  );
  await variant.press('ArrowDown');
  await expect(row(page, 'Matching clone')).toHaveAttribute('aria-selected', 'true');
  await expect(mutations(page)).toHaveCount(0);
  await expect(page.getByTestId('shared-sequence-read-viewer')).toHaveAttribute(
    'data-read-lane-ids',
    'alignment-query-matching-clone'
  );
  await row(page, 'Matching clone').press('ArrowUp');
  await expect(mutations(page).getByRole('option')).toHaveCount(fixture.mutationCount);
  await variant.press('ArrowDown');
  await page.evaluate(async ({ documentId }) => {
    await (window as unknown as DesktopTestWindow).__storeRefs.verificationStore
      .getState()
      .saveSidecar(documentId, {
        preserveStaleChecksum: true,
        throwOnError: true,
      });
  }, fixture);
  const packageRoot = dirname(fixture.referencePath);
  const marker = parseSequencePackageDocument(
    readFileSync(sequencePackagePaths(packageRoot).metaPath, 'utf8')
  );
  const [history] = sequencePackageMembersWithRole(marker.members, 'alignment');
  expect(history).toBeDefined();
  const saved = JSON.parse(readFileSync(fromPackageRelative(history.path, packageRoot), 'utf8'));
  expect(
    saved.sessions
      .find((item: any) => item.id === fixture.sessionId)
      .tracks.map((item: any) => item.id)
  ).toEqual([fixture.variantId, 'matching-clone']);
  expect(readFileSync(fixture.referencePath, 'utf8')).toBe(referenceBefore);
  const reopened = await relaunchElectron(fixture.workspaceRoot);
  watch(reopened);
  const referenceRoot = dirname(fixture.referencePath);
  let parentPath = fixture.workspaceRoot;
  const parentSegments = relative(fixture.workspaceRoot, referenceRoot)
    .split(sep)
    .filter(Boolean)
    .slice(0, -1);
  for (const segment of ['', ...parentSegments]) {
    if (segment) parentPath = join(parentPath, segment);
    const parent = reopened.locator(`[data-entry-path=${JSON.stringify(parentPath)}]`);
    await expect(parent).toBeVisible();
    if ((await parent.getAttribute('aria-expanded')) !== 'true') await parent.click();
    await expect(parent).toHaveAttribute('aria-expanded', 'true');
  }
  const referenceRow = reopened.locator(
    `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(referenceRoot)}]`
  );
  await expect(referenceRow).toBeVisible();
  await referenceRow.dblclick();
  await expect(reopened.getByTestId('sequence-loaded')).toBeVisible();
  if (!(await row(reopened, 'Matching clone').isVisible()))
    await reopened.getByTestId('toolbar-alignments').click();
  await expect(row(reopened, 'Matching clone')).toHaveAttribute('aria-selected', 'true');
  await expect(mutations(reopened)).toHaveCount(0);
  await row(reopened, fixture.variantLabel).click();
  await expect(mutations(reopened).getByRole('option')).toHaveCount(fixture.mutationCount);
  await expect(reopened.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  expect(readFileSync(fixture.referencePath, 'utf8')).toBe(referenceBefore);
  expect(pageErrors).toEqual([]);
});
