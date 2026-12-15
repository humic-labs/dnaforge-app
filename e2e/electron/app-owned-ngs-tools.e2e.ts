// @electron-lane macos-gpu
import { ELECTRON_APPLICATION_ROOT, API_DIR } from './helpers/electron-application-paths';
import { resolveDevPython } from '../../apps/desktop/src/main/sidecar-binary';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { expect, test as base } from './electron-fixtures';
import { createSequenceOnlyNcbiDatasetsReferenceFixture } from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import {
  isPositiveCoverageAndExactReads,
  readImportedBamLane,
  readPileupTruth,
} from './custom-reference-import/pileup-payload';
import { waitForViewerAlive } from './indexed-view/harness';
import {
  collectOwnedNgsArtifacts,
  assertOwnedNgsArtifactsUnchanged,
} from './custom-reference-import/owned-ngs-artifacts';

const test = base.extend<{ inputDirectory: string }>({
  inputDirectory: async ({ workspace }, use) => {
    const directory = mkdtempSync(join(dirname(workspace.dir), 'external-ngs-inputs-'));
    try {
      await use(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
});

test.use({ sidecarOwnership: 'electron' });
test.skip(process.platform !== 'darwin', 'App-owned macOS helpers require the macos-gpu lane.');
const inheritedHelpers = process.env.DNAFORGE_HELPERS_DIR;
let helpers: string;
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

test.beforeAll(() => {
  test.setTimeout(300000);
  helpers = mkdtempSync(join(tmpdir(), 'dnaforge-owned-ngs-'));
  cpSync(
    inheritedHelpers || join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/resources/helpers'),
    helpers,
    {
      recursive: true,
    }
  );
  execFileSync(
    process.execPath,
    [
      join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/scripts/build-ngs-tools.mjs'),
      '--arch',
      process.arch,
      '--output-dir',
      helpers,
    ],
    { cwd: ELECTRON_APPLICATION_ROOT, stdio: 'inherit', timeout: 240000 }
  );
  process.env.DNAFORGE_HELPERS_DIR = helpers;
});

test.afterAll(() => {
  if (inheritedHelpers === undefined) delete process.env.DNAFORGE_HELPERS_DIR;
  else process.env.DNAFORGE_HELPERS_DIR = inheritedHelpers;
  if (helpers) rmSync(helpers, { recursive: true, force: true });
});

test('tiny owned-tool alignment imports with exact coordinates and pileup in the app', async ({
  page,
  electronApp,
  inputDirectory,
}, info) => {
  test.setTimeout(180000);
  const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(inputDirectory);
  const files = unzipSync(readFileSync(reference.zipPath));
  const fasta = Object.entries(files).find(([name]) => name.endsWith('.fna'));
  if (!fasta) throw new Error('Reference fixture has no FASTA');
  const text = strFromU8(fasta[1]);
  const first = text.split('>')[1];
  if (!first) throw new Error('Reference fixture has no first contig');
  const sequence = first.split(/\r?\n/u).slice(1).join('');
  const read = sequence.slice(8199, 8199 + 384);
  expect(read).toHaveLength(384);
  const fastaPath = join(inputDirectory, 'owned-reference.fasta');
  const fastqPath = join(inputDirectory, 'owned-read.fastq');
  const bamPath = join(inputDirectory, 'owned-alignment.bam');
  writeFileSync(fastaPath, text);
  writeFileSync(fastqPath, `@owned-read\n${read}\n+\n${'I'.repeat(read.length)}\n`);
  const inputHashes = [fastaPath, fastqPath, reference.zipPath].map(sha);
  execFileSync(
    resolveDevPython(API_DIR),
    [
      resolve('e2e/electron/custom-reference-import/owned-ngs-bam-fixture.py'),
      fastaPath,
      fastqPath,
      bamPath,
      reference.contigs[0].sourceSeqId,
    ],
    { env: { ...process.env, DNAFORGE_HELPERS_DIR: helpers }, stdio: 'inherit', timeout: 30000 }
  );
  const outputHashes = [bamPath, `${bamPath}.bai`].map(sha);
  const retained = collectOwnedNgsArtifacts({
    helpers,
    inputs: [fastaPath, fastqPath, reference.zipPath],
    outputs: [bamPath, `${bamPath}.bai`],
  });
  for (const file of retained) {
    await info.attach(`actual-owned-${file.kind}-${file.name}`, {
      path: file.path,
      contentType:
        file.kind === 'license'
          ? 'text/plain'
          : file.name.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream',
    });
  }
  await info.attach('actual-owned-artifact-inventory', {
    body: Buffer.from(
      JSON.stringify(
        {
          schema: 'dnaforge.owned-ngs-native-artifacts.v1',
          scope: 'tiny-source-app-integration',
          candidateCommit: process.env.GITHUB_SHA ?? null,
          files: retained,
        },
        null,
        2
      )
    ),
    contentType: 'application/json',
  });
  await info.attach('actual-owned-tool-provenance', {
    path: `${bamPath}.provenance.json`,
    contentType: 'application/json',
  });
  await electronApp.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows()[0];
    if (!owner) throw new Error('Owned tool integration window missing');
    owner.setContentSize(1680, 1200);
  });
  await page.evaluate(
    'window.__webglExposeForTests = true; window.__e2e119ExposePileupRows = true;'
  );
  await installOpenDialogQueue(electronApp, [[reference.zipPath], [bamPath]]);
  try {
    await page.getByTestId('reference-picker-open').click();
    await page
      .getByRole('region', { name: 'Reference genome library' })
      .getByTestId('reference-import-custom')
      .click();
    await page
      .getByRole('dialog', { name: 'Add reference' })
      .getByTestId('reference-import-browse')
      .click();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 60000 });
    expect(await waitForViewerAlive(page, 60000)).toBe(true);
    await page.getByTestId('track-gutter-add').first().click();
    const addData = page.getByRole('dialog', { name: 'Add data' });
    await addData.getByRole('tab', { name: 'Files' }).click();
    await addData.getByTestId('add-data-files-choose').click();
    await expect
      .poll(async () => (await readImportedBamLane(page, bamPath)) !== null, { timeout: 60000 })
      .toBe(true);
    await addData.getByRole('button', { name: 'Close data picker' }).click();
    await expect(addData).toHaveCount(0);
    await page.getByLabel('Window size').selectOption('500', { force: true });
    await page.getByLabel('Go to coordinate').fill('8150');
    await page.getByRole('button', { name: 'Go to entered coordinate' }).click();
    const lane = await readImportedBamLane(page, bamPath);
    if (!lane) throw new Error('Owned BAM source was not retained');
    let truth = await readPileupTruth(page, lane.trackId);
    await expect
      .poll(
        async () => {
          truth = await readPileupTruth(page, lane.trackId);
          return isPositiveCoverageAndExactReads(truth, 1) && truth.coverageSignalMaxDepth === 1;
        },
        {
          timeout: 60000,
          message:
            'actual owned-tool BAM must paint exactly one read and depth one at the independently expected locus',
        }
      )
      .toBe(true);
    await info.attach('actual-owned-presented-oracle', {
      body: Buffer.from(
        JSON.stringify(
          {
            expected: {
              reference: reference.contigs[0].sourceSeqId,
              start1: 8200,
              cigar: '384M',
              primaryCount: 1,
              coverageMaxDepth: 1,
            },
            observed: truth,
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
    assertOwnedNgsArtifactsUnchanged(retained);
    expect([fastaPath, fastqPath, reference.zipPath].map(sha)).toEqual(inputHashes);
    expect([bamPath, `${bamPath}.bai`].map(sha)).toEqual(outputHashes);
    await page.screenshot({ path: info.outputPath('owned-tools-import.png') });
  } finally {
    await restoreOpenDialog(electronApp);
  }
});
