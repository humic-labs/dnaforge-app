// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';

test('sequence fonts use bundled JetBrains Mono at every weight on every OS', async ({
  page,
  workspace,
}) => {
  await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const monoFamily = await page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--font-mono')
      .split(',')[0]
      .replace(/['"]/g, '')
      .trim()
  );
  expect(
    monoFamily,
    'Sequence inputs must choose the same bundled default on macOS and Windows'
  ).toBe('JetBrains Mono');
  const faces = await page.evaluate(() =>
    Array.from(document.fonts, (face) => ({
      family: face.family.replace(/['"]/g, ''),
      weight: face.weight,
      status: face.status,
    })).filter((face) => face.family === 'JetBrains Mono')
  );
  expect(faces, 'Missing bundled sequence font: OS fallback changes nucleotide rendering').toEqual(
    [400, 500, 600, 700].map((weight) => ({
      family: 'JetBrains Mono',
      weight: String(weight),
      status: 'loaded',
    }))
  );
  await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.id = 'sequence-font-probe';
    probe.textContent = 'ACGTNacgtn';
    probe.style.fontFamily = 'var(--font-mono)';
    probe.style.fontSize = '14px';
    probe.style.fontWeight = '400';
    document.body.appendChild(probe);
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '#sequence-font-probe',
    });
    for (const [weight, postScriptName] of [
      [400, 'JetBrainsMono-Regular'],
      [500, 'JetBrainsMono-Medium'],
      [600, 'JetBrainsMono-SemiBold'],
      [700, 'JetBrainsMono-Bold'],
    ] as const) {
      await page.evaluate(async (weight) => {
        const probe = document.getElementById('sequence-font-probe');
        if (!probe) throw new Error('Sequence font probe is missing.');
        probe.style.fontWeight = String(weight);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
      }, weight);
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      expect(
        fonts,
        `Sequence glyphs must use the bundled ${weight} face without substitution`
      ).toEqual([
        expect.objectContaining({
          familyName: expect.stringMatching(/^JetBrains Mono/),
          postScriptName,
          isCustomFont: true,
          glyphCount: 10,
        }),
      ]);
    }
  } finally {
    await cdp.detach();
    await page.evaluate(() => document.getElementById('sequence-font-probe')?.remove());
  }
});
