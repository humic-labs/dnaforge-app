import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2);
const out = path.resolve(args[args.indexOf('--out') + 1] ?? '');
assert.ok(
  args.includes('--out') && out,
  'Pass --out with an evidence directory outside the checkout.'
);
assert.ok(!out.startsWith(`${root}${path.sep}`), 'Keep evidence outside the checkout.');
mkdirSync(out, { recursive: true });

const settings = Object.fromEntries(
  readFileSync(path.join(root, 'apps/desktop/.env.local'), 'utf8')
    .split(/\r?\n/u)
    .filter((line) => /^[A-Z_]+=/u.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
);
const debugPort = settings.DESKTOP_DEBUG_PORT;
assert.ok(debugPort, 'Set DESKTOP_DEBUG_PORT in apps/desktop/.env.local.');

const observe = args.includes('--observe');
const check = (condition, message) => {
  if (observe) return;
  assert.ok(condition, message);
};
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
const context = browser.contexts()[0];
const page = context.pages().find((candidate) => !candidate.url().startsWith('devtools://'));
assert.ok(page, 'The app has no renderer page.');
await page.waitForFunction(() => Boolean(window.__test?.getDesignStore), null, {
  timeout: 180_000,
});

const receipt = { designId: null, steps: [] };
const shot = async (name) => {
  await page.screenshot({ path: path.join(out, `${name}.png`) });
};
const linkState = () =>
  page.evaluate(() => {
    const design = Object.values(window.__test.getDesignStore().designs).find(
      (candidate) => candidate.designPrimers.length > 0
    );
    if (!design) return null;
    const primers = design.designPrimers.flatMap((pair) => [pair.forward, pair.reverse]);
    return {
      designId: design.id,
      designVersion: design.version,
      primers: primers.map((primer) => ({
        id: primer.id,
        name: primer.name,
        sequence: primer.sequence.toUpperCase(),
      })),
      links: (design.savedPrimerLinks ?? []).map((link) => ({
        primerId: link.primerId,
        oligoId: link.oligoId,
        linkedSequence: link.linkedSequence ?? null,
      })),
    };
  });
const agreement = (state) => {
  const byId = new Map(state.primers.map((primer) => [primer.id, primer]));
  return state.links.map((link) => {
    const primer = byId.get(link.primerId);
    return {
      primerId: link.primerId,
      primerName: primer?.name ?? null,
      hasPrimer: Boolean(primer),
      agrees: Boolean(primer && link.linkedSequence === primer.sequence),
    };
  });
};
const status = page.getByTestId('assembly-primers-oligo-status');
const statusText = async () =>
  (await status.count()) > 0 ? (await status.innerText()).trim() : null;
const record = async (name) => {
  const state = await linkState();
  const step = {
    name,
    status: await statusText(),
    rows: await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="assembly-primer-saved-oligo-"]')].map(
        (cell) => ({
          position: cell.getAttribute('data-testid').replace('assembly-primer-saved-oligo-', ''),
          state: cell.getAttribute('data-link-state'),
          text: cell.innerText.replace(/\s+/gu, ' ').trim(),
        })
      )
    ),
    links: state?.links.length ?? 0,
    disagreeing: state ? agreement(state).filter((item) => !item.agrees) : [],
  };
  receipt.steps.push(step);
  await shot(name);
  writeFileSync(path.join(out, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  return step;
};

await page.getByTestId('dev-scenarios-button').click();
const scenarioFilter = page.getByPlaceholder('Filter scenarios');
await expect(scenarioFilter).toBeVisible();
await scenarioFilter.fill('realAssemblyGibsonPcrPcr');
await page.getByTestId('devpanel-real-assembly-gibson-pcr-pcr').click();
await expect
  .poll(async () => (await linkState())?.primers.length ?? 0, { timeout: 120_000 })
  .toBeGreaterThan(0);
const drafted = await linkState();
receipt.designId = drafted.designId;

await expect(status).toBeVisible({ timeout: 60_000 });
await record('01-drafted');

await page.getByTestId('assembly-primers-save-to-registry').click();
await expect
  .poll(async () => (await linkState())?.links.length ?? 0, { timeout: 180_000 })
  .toBe(drafted.primers.length);
const linked = await record('02-linked-to-registry');
check(linked.disagreeing.length === 0, 'Freshly linked primers must agree with their oligos.');
check(
  linked.rows.length > 0 && linked.rows.every((row) => row.state === 'linked'),
  `Every primer row must read linked: ${JSON.stringify(linked.rows)}`
);

const homologyInput = page.getByTestId('assembly-workbench-homology-left-0');
await expect(homologyInput).toBeVisible({ timeout: 60_000 });
const settleWorkbenchIdentity = async () => {
  const start = Number(await homologyInput.inputValue());
  await homologyInput.fill(String(start + 1));
  await homologyInput.press('Enter');
  await expect
    .poll(async () => Number(await homologyInput.inputValue()), { timeout: 60_000 })
    .toBe(start + 1);
  await page.getByTestId('assembly-primers-save-to-registry').click();
  await expect
    .poll(async () => (await linkState())?.links.length ?? 0, { timeout: 180_000 })
    .toBe(drafted.primers.length);
};
await settleWorkbenchIdentity();
const settled = await linkState();
check(
  agreement(settled).filter((item) => !item.agrees).length === 0,
  'Relinked primers must agree with their oligos.'
);
await record('02b-relinked-on-stable-ids');

const before = Number(await homologyInput.inputValue());
receipt.homology = { before, after: before + 6 };
await homologyInput.fill(String(before + 6));
await homologyInput.press('Enter');
await expect
  .poll(
    async () => {
      const state = await linkState();
      if (!state) return null;
      return state.primers.map((primer) => primer.sequence).join('|');
    },
    { timeout: 60_000 }
  )
  .not.toBe(settled.primers.map((primer) => primer.sequence).join('|'));
await expect
  .poll(
    async () => {
      const state = await linkState();
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid^="assembly-primer-saved-oligo-"]')].map(
          (cell) => cell.getAttribute('data-link-state')
        )
      );
      if (!state || rows.length !== state.primers.length || rows.some((row) => !row)) return null;
      return rows.filter((row) => row === 'linked').length === state.links.length;
    },
    { timeout: 120_000 }
  )
  .toBe(true);
if (observe) {
  await expect
    .poll(
      async () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-testid^="assembly-primer-saved-oligo-"]')].some(
            (cell) =>
              [
                'draft-primer-changed',
                'oligo-bases-changed',
                'oligo-unavailable',
                'unsaved',
              ].includes(cell.getAttribute('data-link-state') ?? '')
          )
        ),
      { timeout: 120_000 }
    )
    .toBe(true);
}
const changed = await record('03-after-homology-change');
const after = await linkState();
receipt.primerChanges = settled.primers.map((primer, index) => ({
  name: primer.name,
  sequenceChanged: after.primers[index]?.sequence !== primer.sequence,
  stillLinked: after.links.some((link) => link.primerId === primer.id),
}));
for (const primer of receipt.primerChanges) {
  check(
    !(primer.sequenceChanged && primer.stillLinked),
    `A changed primer must not stay linked: ${primer.name}`
  );
  check(
    primer.sequenceChanged || primer.stillLinked,
    `An unchanged primer must keep its link: ${primer.name}`
  );
}

check(
  changed.disagreeing.length === 0,
  `No link may disagree with its primer after the change: ${JSON.stringify(changed.disagreeing)}`
);
check(
  changed.rows.every(
    (row) =>
      !['draft-primer-changed', 'oligo-bases-changed', 'oligo-unavailable'].includes(row.state)
  ),
  `No row may report a stale link: ${JSON.stringify(changed.rows)}`
);
check(
  !/needs attention|need attention/iu.test(changed.status ?? ''),
  `The status line must not report a link that needs attention: ${changed.status}`
);
check(
  changed.rows.length === settled.primers.length,
  'Every primer row must report a saved-oligo state after the change.'
);
check(
  receipt.primerChanges.some((primer) => primer.sequenceChanged && !primer.stillLinked),
  'The journey must change at least one linked primer.'
);
check(
  receipt.primerChanges.some((primer) => !primer.sequenceChanged && primer.stillLinked),
  'The journey must keep the links of primers it did not change.'
);

writeFileSync(path.join(out, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(JSON.stringify(receipt, null, 2));
await browser.close();
