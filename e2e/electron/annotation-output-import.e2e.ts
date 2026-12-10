// @electron-lane linux
import { captureElectronRuntimeDiagnostics, test, expect } from './electron-fixtures';
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

test.use({ sidecarOwnership: 'electron' });

const externalOutputRoots: string[] = [];
test.afterEach(() => {
  for (const root of externalOutputRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

for (const format of ['json', 'gff3'] as const) {
  test(`ordinary external ${format} annotation output saves without a receipt or a new analysis`, async ({
    page,
    workspace,
    electronApp,
  }, testInfo) => {
    const marker = 'E2E2728_external_annotation';
    const outputRoot = mkdtempSync(join(tmpdir(), 'dnaforge-external-annotation-result-'));
    externalOutputRoots.push(outputRoot);
    const outputPath = join(outputRoot, `external-result.${format}`);
    writeFileSync(
      outputPath,
      format === 'gff3'
        ? [
            '##gff-version 3',
            '##sequence-region pUC19 1 2686',
            [
              'pUC19',
              'dnaforge-annotation',
              'misc_feature',
              '50',
              '150',
              '.',
              '+',
              '.',
              `ID=feature-1;Name=${marker};accession=;identity=100;coverage=100;fragment=false;description=Imported%20test%20result;ref_start=1;ref_end=101;ref_length=101;db_source=nucleotide;annotation_type=misc_feature`,
            ].join('\t'),
            '',
          ].join('\n')
        : JSON.stringify({
            sequence_length: 2686,
            features: [
              {
                name: marker,
                accession: '',
                start: 50,
                end: 150,
                strand: 1,
                identity: 100,
                coverage: 100,
                fragment: false,
                type: 'misc_feature',
                description: 'Imported test result',
                ref_start: 1,
                ref_end: 101,
                ref_length: 101,
                db_source: 'nucleotide',
              },
            ],
          })
    );
    await testInfo.attach('external-annotation-output', {
      path: outputPath,
      contentType: format === 'json' ? 'application/json' : 'text/plain',
    });
    await electronApp.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, outputPath);

    const scientificSubmissions: string[] = [];
    const runtimeErrors: string[] = [];
    const parserFailures: number[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('response', (response) => {
      if (
        new URL(response.url()).pathname === '/annotation/output/parse' &&
        response.status() >= 400
      ) {
        parserFailures.push(response.status());
      }
    });
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && ['/annotation', '/operations/annotation'].includes(path))
        scientificSubmissions.push(path);
    });
    await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const documentId = await page.evaluate(
      () => window.__test?.getLoadedSequences().activeDocumentId
    );
    expect(documentId).toBeTruthy();
    if (!documentId) throw new Error('The fixture sequence has no document identity.');
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 45_000,
        intervals: [250, 500, 1_000],
        message: 'The app-owned annotation parser must be ready before importing a result.',
      })
      .toBe('ready');
    await testInfo.attach('sidecar-startup-diagnostics', {
      body: captureElectronRuntimeDiagnostics(electronApp),
      contentType: 'text/plain',
    });
    await page.getByTestId('toolbar-auto-annotate').click();
    await page.getByRole('tab', { name: 'Annotations', exact: true }).click();
    await page.getByRole('button', { name: 'Import results', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Import review', exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText(/exact sequence used for this result is unknown/i)).toBeVisible();
    expect(readFileSync(workspace.gbFile, 'utf8')).not.toContain(marker);
    await page.getByRole('button', { name: 'Apply (1)', exact: true }).click();
    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8'), { timeout: 15000 })
      .toContain(marker);
    const saved = readFileSync(workspace.gbFile, 'utf8');
    expect(saved).toContain('dnaforge_annotation_output_sha256');
    expect(saved).not.toContain('dnaforge_operation_id');
    await expect
      .poll(
        () =>
          execFileSync(
            'git',
            [
              '-C',
              workspace.dir,
              'show',
              `HEAD:${relative(workspace.dir, workspace.gbFile).split(sep).join('/')}`,
            ],
            { encoding: 'utf8' }
          ),
        { timeout: 15000 }
      )
      .toContain(marker);
    await page.reload();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15000 });
    await expect
      .poll(
        () =>
          page.evaluate(
            ({ documentId, marker }) =>
              window.__test
                ?.getSequenceStore()
                .savedSequences[
                  documentId
                ]?.annotations?.filter((annotation) => annotation.name === marker).length,
            { documentId, marker }
          ),
        { timeout: 15000 }
      )
      .toBe(1);
    expect(scientificSubmissions).toEqual([]);
    expect(runtimeErrors).toEqual([]);
    expect(parserFailures).toEqual([]);
  });
}
