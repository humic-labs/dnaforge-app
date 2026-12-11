// @electron-lane linux
import { createHash } from 'node:crypto';
import { collectPageErrors, test, expect } from './electron-fixtures';
import { openSavedChatStructure } from './helpers/open-saved-chat-structure';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';
import { readActiveStructureCameraSnapshot } from './cross-surface-residue/bridge';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';

test('Settings and Reference Genomes hide a saved chat protein and restore the same camera', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const { snapshot, seeded, preview, inset, key } = await openSavedChatStructure(
    page,
    workspace.dir
  );
  const camera = await readActiveStructureCameraSnapshot(page, key);
  expect(camera).not.toBeNull();
  await info.attach('chat-protein-before-settings', pngAttachment(await page.screenshot()));
  const observations = [];
  for (const takeover of ['settings-button', 'reference-picker-open']) {
    await page.getByTestId(takeover).click();
    await expect(page.getByTestId('explorer-workspace-surface')).toHaveAttribute('inert', '');
    const visibleDescendants = () =>
      preview.evaluate((el) =>
        [el, ...el.querySelectorAll('*')]
          .filter((node) => {
            const style = getComputedStyle(node);
            const bounds = node.getBoundingClientRect();
            return (
              style.visibility === 'visible' &&
              bounds.width > 0 &&
              bounds.height > 0 &&
              node.checkVisibility({ visibilityProperty: true })
            );
          })
          .map((node) => ({ tag: node.tagName, testId: node.getAttribute('data-testid') }))
      );
    await info.attach(`chat-protein-under-${takeover}`, pngAttachment(await page.screenshot()));
    await expect.poll(visibleDescendants).toEqual([]);
    await expect(inset).toHaveCount(0);
    observations.push({ takeover, visible: await visibleDescendants() });
    await page.getByTestId('ai-tools-button').click();
    await expect(inset).toHaveAttribute('data-preview-state', 'loaded', { timeout: 60_000 });
    await expectScientificMolstarDraw(page, key);
    await expect.poll(() => readActiveStructureCameraSnapshot(page, key)).toEqual(camera);
  }
  const stored = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ data: string }>>(
        'SELECT data FROM entity_references WHERE id=?',
        [id]
      ),
    seeded.referenceId
  );
  expect(stored).toEqual([{ data: seeded.data }]);
  expect(createHash('sha256').update(snapshot.coordinates.text).digest('hex')).toBe(
    snapshot.coordinates.sha256
  );
  await info.attach('chat-protein-restored', pngAttachment(await page.screenshot()));
  await info.attach(
    'chat-protein-visibility-readback',
    jsonAttachment({ observations, camera, errors })
  );
  expect(errors).toEqual([]);
});
