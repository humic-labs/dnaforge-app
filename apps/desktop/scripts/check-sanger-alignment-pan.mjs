import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import sharp from 'sharp';

export async function checkSangerAlignmentPan(page, view, out) {
  await mkdir(out, { recursive: true });
  await page.evaluate(
    async (file) => (await import('/src/features/sequence/open-track-view.ts')).openTrackView(file),
    view
  );
  const canvas = page
    .locator('canvas[data-sequence-wheel-zoom-target]')
    .filter({ visible: true })
    .first();
  await canvas.waitFor();
  const rows = page.locator('[data-track-gutter-row]').filter({ visible: true });
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-testid^="track-gutter-row-alignment-query-"]')].filter(
        (row) => row.clientWidth && row.clientHeight > 60
      ).length >= 2
  );
  const box = await canvas.boundingBox();
  const viewportWidth = await page.evaluate(() => window.innerWidth);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(-10000, 0);
  await page.waitForTimeout(350);
  await page.mouse.wheel(2200, 0);
  await page.waitForTimeout(350);
  const bands = await rows.evaluateAll((rows) =>
    rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return { name: row.innerText, id: row.dataset.testid, y: rect.y, h: rect.height };
    })
  );
  const reference = bands.find((band) => band.id.endsWith('reference'));
  const consensus = bands.find(
    (band) => band.id.includes('alignment-sample') || band.id.includes('alignment-consensus')
  );
  const reads = bands.filter((band) => band.id.includes('alignment-query-'));
  assert.ok(
    reference && consensus && reads.length >= 2,
    'Use a gapped alignment with a consensus and forward and reverse AB1 reads.'
  );
  const before = await page.screenshot({ path: join(out, 'before-pan.png'), scale: 'css' });
  await page.mouse.wheel(80, 0);
  await page.waitForTimeout(350);
  const after = await page.screenshot({ path: join(out, 'after-pan.png'), scale: 'css' });
  async function displacement(band, region) {
    const top = Math.round(band.y + band.h * region[0]);
    const bottom = Math.min(
      Math.floor(box.y + box.height),
      Math.floor(band.y + band.h * region[1])
    );
    assert.ok(bottom - top >= 5, 'The measured row must be visible: ' + band.name);
    const crop = {
      left: Math.ceil(box.x + 8),
      top,
      width: Math.floor(box.width - 16),
      height: bottom - top,
    };
    const [a, b] = await Promise.all(
      [before, after].map((image) =>
        sharp(image).resize({ width: viewportWidth }).extract(crop).removeAlpha().raw().toBuffer()
      )
    );
    const scores = [];
    for (let shift = 0; shift <= Math.min(200, Math.floor(crop.width / 3)); shift++) {
      let total = 0,
        count = 0;
      for (let y = 0; y < crop.height; y += 2)
        for (let x = 4; x < crop.width - 204; x += 2) {
          const i = (y * crop.width + x) * 3,
            j = i + shift * 3;
          for (let channel = 0; channel < 3; channel++)
            total += Math.abs(a[j + channel] - b[i + channel]);
          count += 3;
        }
      scores.push(total / count);
    }
    const shift = scores.indexOf(Math.min(...scores));
    assert.ok(
      shift > 4 && scores[shift] < scores[0] * 0.5,
      `No shared horizontal movement in ${band.name} at ${region} (best ${shift}px, change ${scores[0]}).`
    );
    return shift;
  }
  const positions = [
    { row: reference.name, shift: await displacement(reference, [0.35, 0.95]) },
    { row: consensus.name, shift: await displacement(consensus, [0.1, 0.9]) },
  ];
  for (const read of reads) {
    positions.push({
      row: read.name,
      peaks: await displacement(read, [0.05, 0.72]),
      calls: await displacement(read, [0.8, 0.98]),
    });
  }
  await writeFile(join(out, 'movement.json'), JSON.stringify(positions, null, 2));
  const expected = positions[0].shift;
  for (const move of positions)
    for (const key of ['shift', 'peaks', 'calls']) {
      if (key in move)
        assert.ok(
          Math.abs(move[key] - expected) <= 1,
          JSON.stringify(move) + ' diverged from the reference at ' + expected + 'px.'
        );
    }
  console.log(JSON.stringify(positions));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    values: { cdp, view, out },
  } = parseArgs({
    options: Object.fromEntries(['cdp', 'view', 'out'].map((key) => [key, { type: 'string' }])),
  });
  assert.ok(cdp && view && out, 'Pass --cdp, --view and --out for an isolated desktop fixture.');
  const browser = await chromium.connectOverCDP(cdp);
  try {
    const page = browser
      .contexts()[0]
      .pages()
      .find((page) => /^https?:/.test(page.url()));
    await checkSangerAlignmentPan(page, view, out);
  } finally {
    await browser.close();
  }
}
