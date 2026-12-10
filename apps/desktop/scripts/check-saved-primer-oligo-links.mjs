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
  const panel = page.locator('[data-testid="devpanel"][data-open="true"]');
  if ((await panel.count()) > 0) {
    await panel.locator('button[title="Close"]').click();
    await expect(panel).toHaveCount(0);
  }
  const later = page.getByRole('button', { name: 'Not now' });
  if (await later.isVisible().catch(() => false)) await later.click();
  const table = page
    .getByTestId('assembly-primers-oligo-status')
    .locator(
      'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " rounded-md ")][1]'
    );
  if ((await table.count()) > 0) {
    await table.scrollIntoViewIfNeeded();
    const rows = table.locator('.overflow-x-auto').first();
    await rows.evaluate((element) => {
      element.scrollLeft = 0;
    });
    await table.screenshot({ path: path.join(out, `${name}-primer-table.png`) });
    await rows.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await table.screenshot({ path: path.join(out, `${name}-saved-oligo-column.png`) });
    await rows.evaluate((element) => {
      element.scrollLeft = 0;
    });
  }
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
        position: `${primer.fragmentIndex}-${primer.direction}`,
        sequence: primer.sequence.toUpperCase(),
      })),
      links: (design.savedPrimerLinks ?? []).map((link) => ({
        primerId: link.primerId,
        oligoId: link.oligoId,
        catalogNumber: link.catalogNumber ?? null,
        artifactRevision: link.artifactRevision,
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
          library:
            cell.querySelector('[data-library-state]')?.getAttribute('data-library-state') ?? null,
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

if ((await page.locator('[data-testid="devpanel"][data-open="true"]').count()) === 0) {
  await page.getByTestId('dev-scenarios-button').click();
}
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

const rowStates = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="assembly-primer-saved-oligo-"]')].map((cell) =>
      cell.getAttribute('data-link-state')
    )
  );
const saveUntilEveryPrimerIsLinked = async () => {
  const save = page.getByTestId('assembly-primers-save-to-registry');
  await expect
    .poll(
      async () => {
        const state = await linkState();
        const rows = await rowStates();
        const linkedEverywhere =
          state !== null &&
          state.links.length === state.primers.length &&
          agreement(state).every((item) => item.agrees) &&
          rows.length === state.primers.length &&
          rows.every((row) => row === 'linked');
        if (linkedEverywhere) return true;
        if ((await save.count()) > 0 && (await save.isEnabled())) await save.click();
        return false;
      },
      { timeout: 180_000, intervals: [1_000] }
    )
    .toBe(true);
};
await saveUntilEveryPrimerIsLinked();
const linked = await record('02-linked-to-registry');
check(linked.disagreeing.length === 0, 'Freshly linked primers must agree with their oligos.');
check(
  linked.rows.length > 0 && linked.rows.every((row) => row.state === 'linked'),
  `Every primer row must read linked: ${JSON.stringify(linked.rows)}`
);

const homologyInput = page.getByTestId('assembly-workbench-homology-left-0');
await expect(homologyInput).toBeVisible({ timeout: 60_000 });
const settleWorkbenchIdentity = async () => {
  const primersBefore = (await linkState()).primers.map((primer) => primer.sequence).join('|');
  const start = Number(await homologyInput.inputValue());
  await homologyInput.fill(String(start + 1));
  await homologyInput.press('Enter');
  await expect
    .poll(async () => Number(await homologyInput.inputValue()), { timeout: 60_000 })
    .toBe(start + 1);
  await expect
    .poll(async () => (await linkState()).primers.map((primer) => primer.sequence).join('|'), {
      timeout: 60_000,
    })
    .not.toBe(primersBefore);
  await saveUntilEveryPrimerIsLinked();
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

const keptPrimer = settled.primers.find((primer) =>
  receipt.primerChanges.some(
    (change) => change.name === primer.name && !change.sequenceChanged && change.stillLinked
  )
);
const keptLink = (await linkState()).links.find((link) => link.primerId === keptPrimer.id);
receipt.libraryEdit = {
  primer: keptPrimer.name,
  position: keptPrimer.position,
  oligoId: keptLink.oligoId,
  linkedRevision: keptLink.artifactRevision,
  ...(await page.evaluate(
    async ({ oligoId }) => {
      const { primerServices } = await import('/src/features/primers/primer-services.ts');
      const { getWorkspaceRootById } = await import('/src/db/workspace-catalog.ts');
      const primer = await primerServices.persistence.getPrimer(oligoId);
      const file = await primerServices.persistence.getCatalogFile(primer.id);
      const owner = await getWorkspaceRootById(file.workspace_id);
      const read = await primerServices.persistence.readArtifact(primer, owner);
      const { annealing } = read.artifact;
      const edit = (acknowledgedLinkedUses) =>
        primerServices.persistence.updateArtifactContent({
          artifactPath: read.path,
          workspaceRoot: owner,
          expectedArtifactRevision: read.artifact.artifactRevision,
          ...(read.acceptedRevision ? { acceptedRevision: read.acceptedRevision } : {}),
          name: read.artifact.name,
          sequence: `G${read.artifact.sequence.bases}`,
          ...(annealing
            ? {
                annealing: {
                  pbsSequence: annealing.pbsSequence,
                  overhangSequence: `G${annealing.overhangSequence}`,
                },
              }
            : {}),
          acknowledgedLinkedUses,
          actor: 'local-user',
        });
      let refusal = null;
      let saved;
      try {
        saved = await edit([]);
      } catch (error) {
        refusal = {
          name: error?.name ?? null,
          uses: (error?.uses ?? []).map((use) => ({ key: use.key, label: use.label })),
        };
        saved = await edit(refusal.uses.map((use) => use.key));
      }
      return {
        catalogNumber: read.artifact.catalogNumber,
        revisionBeforeEdit: read.artifact.artifactRevision,
        unacknowledgedRefusal: refusal,
        revisionAfterEdit: saved.artifact?.artifactRevision ?? null,
      };
    },
    { oligoId: keptLink.oligoId }
  )),
};
const nudgeFrom = Number(await homologyInput.inputValue());
await homologyInput.fill(String(nudgeFrom + 1));
await homologyInput.press('Enter');
const keptCell = page.getByTestId(`assembly-primer-saved-oligo-${keptPrimer.position}`);
await expect
  .poll(
    async () => {
      const state = await keptCell.getAttribute('data-link-state');
      const library = await keptCell
        .locator('[data-library-state]')
        .getAttribute('data-library-state', { timeout: 500 })
        .catch(() => null);
      return state !== 'linked' || library !== null;
    },
    { timeout: 120_000 }
  )
  .toBe(true);
const edited = await record('04-after-library-oligo-edit');
const afterEdit = await linkState();
const keptRow = edited.rows.find((row) => row.position === keptPrimer.position);
receipt.libraryEdit.row = keptRow;
receipt.libraryEdit.linkAfter =
  afterEdit.links.find((link) => link.primerId === keptPrimer.id) ?? null;
check(
  receipt.libraryEdit.linkAfter?.oligoId === keptLink.oligoId &&
    receipt.libraryEdit.linkAfter?.artifactRevision === keptLink.artifactRevision,
  `Editing the oligo in the library must not remove or move the link: ${JSON.stringify(receipt.libraryEdit)}`
);
check(
  keptRow?.state === 'linked' && keptRow?.library === 'changed',
  `The row must stay linked and report the library change: ${JSON.stringify(keptRow)}`
);
check(
  edited.disagreeing.length === 0,
  `No link may disagree with its primer: ${JSON.stringify(edited.disagreeing)}`
);
check(
  receipt.libraryEdit.unacknowledgedRefusal?.name === 'LinkedOligoChangeUnconfirmedError' &&
    receipt.libraryEdit.unacknowledgedRefusal.uses.some(
      (use) => use.key === `assembly-draft:${receipt.designId}`
    ),
  `Changing a linked oligo without acknowledging its assemblies must be refused before writing: ${JSON.stringify(receipt.libraryEdit)}`
);

const readOligo = (oligoId) =>
  page.evaluate(async (id) => {
    const { primerServices } = await import('/src/features/primers/primer-services.ts');
    const { getWorkspaceRootById } = await import('/src/db/workspace-catalog.ts');
    const primer = await primerServices.persistence.getPrimer(id);
    const file = await primerServices.persistence.getCatalogFile(primer.id);
    const owner = await getWorkspaceRootById(file.workspace_id);
    const read = await primerServices.persistence.readArtifact(primer, owner);
    return { name: read.artifact.name, revision: read.artifact.artifactRevision };
  }, oligoId);
const designName = await page.evaluate(
  (id) => window.__test.getDesignStore().designs[id]?.name ?? null,
  receipt.designId
);
await page.evaluate(
  async ({ entityId, fallbackSearch }) => {
    const { requestRegistryOpen } = await import('/src/shared/registry-events.ts');
    requestRegistryOpen({ entityId, fallbackSearch });
  },
  { entityId: keptLink.oligoId, fallbackSearch: receipt.libraryEdit.catalogNumber }
);
const preview = page.locator(
  `[data-testid="lims-registry-preview"][data-entity-id="${keptLink.oligoId}"]`
);
await expect(preview).toBeVisible({ timeout: 60_000 });
const uses = preview.getByTestId('primer-assembly-uses');
const listed = await uses
  .locator(`[data-design-id="${receipt.designId}"]`)
  .first()
  .waitFor({ timeout: 20_000 })
  .then(() => true)
  .catch(() => false);
await page.screenshot({ path: path.join(out, '05-registry-oligo-linked-assemblies.png') });
const beforeWarning = await readOligo(keptLink.oligoId);
const renamed = `${beforeWarning.name} (renamed)`;
await preview.getByRole('button', { name: 'Edit Name' }).click();
await preview.getByRole('textbox', { name: 'Name' }).fill(renamed);
await preview.getByRole('button', { name: 'Update entity' }).click();
const dialog = page.getByTestId('confirm-dialog');
const warned = await dialog
  .waitFor({ timeout: 15_000 })
  .then(() => true)
  .catch(() => false);
receipt.registryWarning = {
  oligoId: keptLink.oligoId,
  designName,
  linkedAssembliesListed: listed,
  linkedAssembliesText: listed ? (await uses.innerText()).trim() : null,
  warningShown: warned,
  warningText: warned ? (await dialog.innerText()).trim() : null,
  before: beforeWarning,
};
await page.screenshot({ path: path.join(out, '06-linked-oligo-edit-warning.png') });
if (warned) {
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(dialog).toHaveCount(0);
  receipt.registryWarning.afterCancel = await readOligo(keptLink.oligoId);
  await page.screenshot({ path: path.join(out, '07-after-cancel.png') });
  await preview.getByRole('button', { name: 'Update entity' }).click();
  await dialog.waitFor({ timeout: 15_000 });
  await page.getByTestId('confirm-dialog-confirm').click();
}
await expect
  .poll(async () => (await readOligo(keptLink.oligoId)).revision, { timeout: 60_000 })
  .toBeGreaterThan(beforeWarning.revision);
receipt.registryWarning.afterConfirm = await readOligo(keptLink.oligoId);
await page.screenshot({ path: path.join(out, '08-after-confirm.png') });
check(listed, 'The Registry view of a linked oligo must list the assembly that uses it.');
check(
  warned && receipt.registryWarning.warningText.includes(designName ?? '\u0000'),
  `Editing a linked oligo must warn and name its assemblies first: ${JSON.stringify(receipt.registryWarning)}`
);
check(
  receipt.registryWarning.afterCancel?.revision === beforeWarning.revision &&
    receipt.registryWarning.afterCancel?.name === beforeWarning.name,
  `Cancelling the warning must leave the oligo unchanged: ${JSON.stringify(receipt.registryWarning)}`
);
check(
  receipt.registryWarning.afterConfirm.name === renamed,
  `Confirming the warning must save the edit: ${JSON.stringify(receipt.registryWarning)}`
);

writeFileSync(path.join(out, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(JSON.stringify(receipt, null, 2));
await browser.close();
