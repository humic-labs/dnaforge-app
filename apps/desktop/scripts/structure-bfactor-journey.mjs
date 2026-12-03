import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { chromium, expect } from '@playwright/test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const settings = parseEnv(await readFile(path.join(root, 'apps/desktop/.env.local'), 'utf8'));
const base = `http://127.0.0.1:${settings.DESKTOP_DEV_PORT}/`;
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${settings.DESKTOP_DEBUG_PORT}`);
const out = process.env.STRUCTURE_JOURNEY_EVIDENCE;

try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((p) => p.url() === base);
  assert.ok(page, 'Start the desktop preview from this checkout.');
  const session = await page.context().newCDPSession(page);
  const modules = { cache: new Set(), capture: new Set() };
  session.on('Debugger.scriptParsed', ({ url }) => {
    const file = url.split('?')[0];
    if (file.endsWith('/embeds/structure3d/molstar/cache.ts')) modules.cache.add(url);
    if (file.endsWith('/embeds/structure3d/molstar/extension-render-capture.ts'))
      modules.capture.add(url);
  });
  await session.send('Debugger.enable');
  await page.waitForFunction(
    () => window.electronAPI?.startup?.getState && document.querySelector('[role=treeitem]'),
    undefined,
    { timeout: 90000 }
  );
  const folder = page.locator('[role=treeitem][data-entry-path$="/structure-comparisons"]').first();
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  await page
    .locator('[role=treeitem][data-entry-path$="/structure-comparisons/1L63.cif"]')
    .first()
    .dblclick();
  const panel = page.getByTestId('structure-3d-panel').filter({ visible: true });
  const settingsButton = panel.getByRole('button', { name: 'Advanced settings', exact: true });
  const view = page.getByTestId('structure-view-recipe-trigger').filter({ visible: true });
  if (!(await view.isVisible())) await settingsButton.click();
  const color = page.getByTestId('color-mode-select').filter({ visible: true });

  async function ribbon() {
    return page.evaluate(
      async ({ cache, capture }) => {
        const viewers = await Promise.all(
          cache.map(async (url) => [...(await import(url)).viewerCache.values()])
        );
        const plugin = viewers
          .flat()
          .find(
            (entry) =>
              entry.container.getBoundingClientRect().width &&
              entry.plugin?.managers.structure.hierarchy.current.structures[0]?.cell.obj?.data.models[0]?.entryId.toUpperCase() ===
                '1L63'
          )?.plugin;
        if (!plugin) return null;
        const renderers = await Promise.all(capture.map((url) => import(url)));
        const components = plugin.managers.structure.hierarchy.current.structures[0].components;
        const polymer = components.find((component) =>
          component.cell.transform.tags?.includes('structure-component-static-polymer')
        );
        if (!polymer) return null;
        const nativeDrawing = polymer.representations
          .filter(
            ({ cell }) => cell.obj.data.repr.state.visible && cell.obj.data.repr.props.alpha > 0
          )
          .map(({ cell }) => [cell.params.values.type.name, cell.params.values.colorTheme.name]);
        const { renderer, postprocessing } = plugin.canvas3d.props;
        const summary = {
          nativeDrawing,
          extensionDrawing: renderers.some((renderer) => renderer.extensionOwnsDrawing(plugin)),
          lighting: [
            postprocessing.outline.name,
            postprocessing.occlusion.name,
            renderer.ambientIntensity,
          ],
          busy: plugin.isBusy || plugin.behaviors.state.isUpdating.value,
        };
        const cell = polymer.representations.find(
          ({ cell }) => cell.params?.values.type.name === 'cartoon'
        )?.cell;
        if (!cell) return summary;
        const representation = cell.obj.data.repr;
        const structure = polymer.cell.obj.data;
        const atoms = {};
        for (const unit of structure.units) {
          if (unit.kind !== 0) continue;
          const h = unit.model.atomicHierarchy;
          for (const element of unit.elements) {
            if (h.atoms.label_atom_id.value(element) !== 'CA') continue;
            if (h.chains.auth_asym_id.value(h.chainAtomSegments.index[element]) !== 'A') continue;
            const residue = h.residues.auth_seq_id.value(h.residueAtomSegments.index[element]);
            if (residue !== 37 && residue !== 99) continue;
            atoms[residue] = {
              value: unit.model.atomicConformation.B_iso_or_equiv.value(element),
              color: representation.theme.color.color(
                { kind: 'element-location', structure, unit, element },
                false
              ),
            };
          }
        }
        return {
          ...summary,
          visible: representation.state.visible,
          theme: cell.params.values.colorTheme.name,
          atoms,
        };
      },
      { cache: [...modules.cache], capture: [...modules.capture] }
    );
  }

  await view.click();
  await page.locator('[data-menu-item-id="cartoon"]').click();
  await expect.poll(async () => Object.keys((await ribbon())?.atoms ?? {})).toEqual(['37', '99']);
  await color.selectOption('chain');
  await expect
    .poll(ribbon)
    .toMatchObject({ visible: true, theme: 'chain-id', extensionDrawing: false });
  await view.click();
  const installed = page.locator('[data-menu-item-id="org.molart.klimt"]');
  if (await installed.isVisible()) {
    await installed.click();
  } else {
    const install = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'Install protein extension…' }).click();
    const chooser = await install;
    await chooser.setFiles(
      path.join(root, 'examples/extensions/molart/dist/klimt.dnaforge-extension.json')
    );
  }
  await expect(view).toContainText('Klimt');
  await expect.poll(ribbon).toMatchObject({ visible: false, extensionDrawing: true });
  await color.selectOption('bfactor');
  try {
    await expect
      .poll(ribbon, { message: 'The visible ribbon must use experimental B factors.' })
      .toMatchObject({
        visible: true,
        extensionDrawing: false,
        theme: 'uncertainty',
      });
  } finally {
    if (out) {
      await mkdir(out, { recursive: true });
      await page.screenshot({ path: path.join(out, 'after-color-choice.png') });
    }
  }
  const result = await ribbon();
  assert.ok(Math.abs(result.atoms[37].value - 56.88) < 0.01);
  assert.ok(Math.abs(result.atoms[99].value - 8.39) < 0.01);
  assert.notEqual(result.atoms[37].color, result.atoms[99].color);
  await expect(view).not.toContainText('Klimt');
  if (out) await writeFile(path.join(out, 'ribbon.json'), JSON.stringify(result, null, 2));
  console.log('1L63 chain A', result.atoms);
  const selectView = async (id) => {
    await view.click();
    await page.locator(`[data-menu-item-id="${id}"]`).click();
  };
  let extensionLighting;
  const standardLight = ['off', 'off', 0.4];
  for (const [id, primary, lighting] of [
    ['cartoon', 'cartoon', standardLight],
    ['surface', 'molecular-surface', ['on', 'on', 0.5]],
    ['ball-and-stick', 'ball-and-stick', standardLight],
    ['spacefill', 'spacefill', standardLight],
    ['illustrative', 'spacefill', ['on', 'on', 1]],
    ['hybrid', 'cartoon', standardLight],
  ]) {
    await selectView(id);
    await expect.poll(ribbon).toMatchObject({
      extensionDrawing: false,
      busy: false,
      lighting,
      nativeDrawing: expect.arrayContaining([[primary, expect.any(String)]]),
    });
    const native = await ribbon();
    await selectView('org.molart.klimt');
    await expect(view).toContainText('Klimt');
    try {
      await expect
        .poll(ribbon, { message: `Klimt must own the protein after ${id}` })
        .toMatchObject({ extensionDrawing: true, busy: false, nativeDrawing: [] });
      const active = await ribbon();
      extensionLighting ??= active.lighting;
      assert.deepEqual(active.lighting, extensionLighting, `Klimt inherited lighting from ${id}`);
    } finally {
      if (out) await page.screenshot({ path: path.join(out, `${id}-to-klimt.png`) });
    }
    await selectView(id);
    await expect.poll(ribbon, { message: `Restore ${id} after Klimt` }).toMatchObject({
      extensionDrawing: false,
      busy: false,
      nativeDrawing: native.nativeDrawing,
      lighting: native.lighting,
    });
    console.log(`Verified ${id} → Klimt → ${id}`);
  }
  await selectView('org.molart.klimt');
  await selectView('surface');
  await selectView('cartoon');
  await expect(view).toHaveText('Cartoon');
  await expect.poll(ribbon).toMatchObject({
    busy: false,
    extensionDrawing: false,
    visible: true,
    nativeDrawing: [['cartoon', expect.any(String)]],
  });
} finally {
  await browser.close();
}
