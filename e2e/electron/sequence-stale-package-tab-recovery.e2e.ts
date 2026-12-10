// @electron-lane linux
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import { test, expect } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';

test('a stale managed tab rebinds to the current package before metadata writes', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  await page.evaluate(async () => {
    await window.__scenarios.applyDevScenarioPreset('sequence-package-metadata');
  });
  const workspaceRoot = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close metadata' }).click();

  const packageRoot = join(workspaceRoot, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const packageId = parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).id;
  const stalePackageRoot = testInfo.outputPath('other-profile', 'pUC19-package');
  mkdirSync(dirname(stalePackageRoot), { recursive: true });
  cpSync(packageRoot, stalePackageRoot, { recursive: true });
  const staleMarkerPath = join(stalePackageRoot, '.forge', 'plasmid.json');
  const staleMarkerBefore = readFileSync(staleMarkerPath);

  await page.evaluate(
    ({ packageId, stalePackageRoot }) => {
      const canvas = window.__canvasStore.getState();
      const found = canvas.findTab('sequence', packageId);
      if (!found) throw new Error(`Sequence tab missing: ${packageId}`);
      const retargetTab = Reflect.get(canvas, 'retargetTab') as (
        panelId: string,
        tabId: string,
        identity: {
          type: 'sequence';
          sequenceDocument: { kind: 'managed-sequence'; packageId: string; packageRoot: string };
        }
      ) => void;
      retargetTab(found.panelId, found.tabId, {
        type: 'sequence',
        sequenceDocument: {
          kind: 'managed-sequence',
          packageId,
          packageRoot: stalePackageRoot,
        },
      });
    },
    { packageId, stalePackageRoot }
  );
  await page.reload();

  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const found = window.__canvasStore.getState().findTab('sequence', id);
        const tab = found
          ? window.__canvasStore
              .getState()
              .panels[found.panelId]?.tabs.find((item) => item.id === found.tabId)
          : null;
        return tab?.sequenceDocument?.kind === 'managed-sequence'
          ? tab.sequenceDocument.packageRoot
          : null;
      }, packageId)
    )
    .toBe(packageRoot);

  await page.getByTestId('toolbar-metadata').click();
  await expect(drawer).toBeVisible();
  await drawer.getByTestId('sequence-metadata-rename-button').click();
  await drawer.getByTestId('sequence-metadata-name').fill('Recovered package identity');
  await drawer.getByTestId('sequence-metadata-name').press('Enter');
  await expect
    .poll(() => parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).name)
    .toBe('Recovered package identity');
  expect(readFileSync(staleMarkerPath)).toEqual(staleMarkerBefore);
  expect(pageErrors).toEqual([]);
  await expect(page.getByText(/WORKSPACE_MUTATION_UNKNOWN_WORKSPACE/)).toHaveCount(0);
});
