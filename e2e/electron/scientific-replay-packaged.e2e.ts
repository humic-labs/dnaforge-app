// @electron-lane live-provider: inspects production replay after real annotation and LIMS imports in the retained signed installer
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import {
  applyImport,
  collectLimsRuntimeFailures,
  dropSequenceFile,
  openImportWizard,
} from './lims-shared';

test('real scientific save has a readable masked production replay', async () => {
  test.skip(
    !process.env.DNAFORGE_PACKAGED_REPLAY_AUTHORITY,
    'Requires retained signed installer and scoped maintainer authority'
  );
  test.setTimeout(240_000);
  const executablePath = process.env.DNAFORGE_PACKAGED_APP_EXECUTABLE;
  if (!executablePath || !existsSync(executablePath))
    throw new Error('Exact packaged executable is absent');
  const authority: NodeJS.ProcessEnv = JSON.parse(
    readFileSync(process.env.DNAFORGE_PACKAGED_REPLAY_AUTHORITY!, 'utf8')
  );
  expect(authority.DNAFORGE_TELEMETRY_ACTOR).toBe('maintainer');
  expect(authority.TELEMETRY_ACTOR_ASSERTION_PRIVATE_KEY).toBeUndefined();
  expect(authority.DNAFORGE_TELEMETRY_CANARY_ID).toBeUndefined();
  const root = join(homedir(), '.waypoint-test');
  mkdirSync(root, { recursive: true });
  const profile = mkdtempSync(join(root, 'scientific-replay-'));
  writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
  const marker = `E2E3048_PRIVATE_${randomUUID()}`;
  const strainMarker = `${marker}_strain`;
  const csvName = 'E2E3048_PATIENT_COHORT_SECRET.csv';
  const genotype = 'delta-lacZ';
  const workspace = createTestWorkspace({ name: marker, fixture: 'smallCircular' });
  const errors: string[] = [];
  const replayRequests: { atMs: number; status: number }[] = [];
  const report: Record<string, unknown> = {
    schema: 'dnaforge.packaged-scientific-replay/v2',
    applicationSource: process.env.DNAFORGE_EXPECTED_APPLICATION_SOURCE,
    appVersion: process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION,
    actor: 'maintainer',
    sentinels: [
      marker,
      strainMarker,
      csvName,
      genotype,
      workspace.dir,
      workspace.gbFile,
      basename(workspace.gbFile),
    ],
    verdict: 'pending',
  };
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  try {
    session = await launchPackagedElectronOverCdp({
      executablePath,
      args: [`--workspace=${workspace.dir}`, `--user-data-dir=${profile}`],
      env: { ...authority, DNAFORGE_BACKGROUND_WINDOW: '1' },
      timeoutMs: 60_000,
      logPath: test.info().outputPath('packaged-native.log'),
    });
    const { page, app } = session;
    const limsFailures = collectLimsRuntimeFailures(page);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (
        url.origin === 'https://us.i.posthog.com' &&
        url.pathname === '/s/' &&
        response.request().method() === 'POST'
      ) {
        replayRequests.push({ atMs: Date.now(), status: response.status() });
      }
    });
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav-about').click();
    const privacy = page.getByTestId('settings-section-privacy');
    await privacy.scrollIntoViewIfNeeded();
    const consent = privacy.getByRole('switch', {
      name: 'Share usage analytics and crash reports',
    });
    if (!(await consent.isChecked())) await consent.click();
    await expect(consent).toBeChecked();
    await expect
      .poll(
        () =>
          replayRequests.filter((request) => request.status >= 200 && request.status < 300).length,
        { timeout: 45_000 }
      )
      .toBeGreaterThan(0);
    await page.getByTestId('files-button').click();
    const entry = page.locator(
      `[data-testid="file-tree-item"][data-entry-path$="${basename(workspace.gbFile)}"]`
    );
    await expect(entry).toBeVisible({ timeout: 15_000 });
    await entry.dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    const canonical = statSync(workspace.gbFile).isFile()
      ? workspace.gbFile
      : join(
          workspace.gbFile,
          readdirSync(workspace.gbFile).find((name) => name.endsWith('.gb')) ?? 'missing.gb'
        );
    const hash = () => createHash('sha256').update(readFileSync(canonical)).digest('hex');
    report.originalSha256 = hash();
    report.actionStartedAtMs = Date.now();
    const cursor = replayRequests.length;
    await page.getByTestId('toolbar-auto-annotate').click();
    await page.getByTestId('add-annotation-button').click();
    await page.getByTestId('add-name-input').fill(marker);
    await page.getByTestId('add-start-input').fill('12');
    await page.getByTestId('add-end-input').fill('20');
    await page.getByTestId('add-save-button').click();
    await expect(page.getByTestId('annotation-add-form')).toBeHidden();
    await expect.poll(() => readFileSync(canonical, 'utf8').includes(marker)).toBe(true);
    report.savedSha256 = hash();
    expect(report.savedSha256).not.toBe(report.originalSha256);
    await expect(page.getByText(marker, { exact: true }).first()).toBeVisible();
    await expect
      .poll(
        () =>
          replayRequests
            .slice(cursor)
            .filter((request) => request.status >= 200 && request.status < 300).length,
        { timeout: 45_000 }
      )
      .toBeGreaterThan(0);
    report.actionCompletedAtMs = Date.now();
    const beforeCommit = workspace.git('rev-parse HEAD').trim();
    const limsStartedAtMs = Date.now();
    const limsCursor = replayRequests.length;
    const consentToast = page
      .getByTestId('toast-info')
      .filter({ hasText: 'DNAForge shares optional usage analytics' });
    if (await consentToast.isVisible().catch(() => false))
      await consentToast.getByTestId('toast-dismiss').click();
    await page.getByTestId('lims-button').click();
    await expect(page.getByTestId('lims-panel')).toBeVisible();
    await openImportWizard(page, 'strain');
    await dropSequenceFile(page, {
      name: csvName,
      content: ['Strain,Genotype', `${strainMarker},${genotype}`].join('\n'),
      expectRecord: false,
    });
    await applyImport(page);
    await expect
      .poll(
        async () => ({
          message: await page
            .getByTestId('lims-message')
            .textContent()
            .catch(() => null),
          commit: workspace.git('log -1 --pretty=%s').trim(),
        }),
        { timeout: 60_000 }
      )
      .toEqual({ message: '1 entities, 0 links, 0 skipped', commit: 'Import 1 strain record' });
    const [record, ...extraRecords] = await page.evaluate(
      async (name) =>
        window.electronAPI.lims.queryEntities({ kind: 'strain', nameLike: name, limit: 2 }),
      strainMarker
    );
    expect(extraRecords).toEqual([]);
    expect(record).toMatchObject({
      kind: 'strain',
      name: strainMarker,
      tombstone: false,
      fields: { genotypeCanonical: genotype },
    });
    const committedPaths = execFileSync(
      'git',
      ['-C', workspace.dir, 'diff-tree', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD'],
      { encoding: 'utf8' }
    )
      .split('\0')
      .filter(Boolean);
    const archivedInput = committedPaths
      .map((path) => ({
        path,
        content: execFileSync('git', ['-C', workspace.dir, 'show', `HEAD:${path}`], {
          encoding: 'utf8',
        }),
      }))
      .find((file) => file.content.includes(strainMarker) && file.content.includes(genotype));
    if (!archivedInput)
      throw new Error('The private input CSV is absent from the durable import commit');
    await expect
      .poll(
        () =>
          replayRequests
            .slice(limsCursor)
            .filter((request) => request.status >= 200 && request.status < 300).length,
        { timeout: 45_000 }
      )
      .toBeGreaterThan(0);
    report.limsImport = {
      startedAtMs: limsStartedAtMs,
      completedAtMs: Date.now(),
      beforeCommit,
      commit: workspace.git('rev-parse HEAD').trim(),
      archivedInputPath: archivedInput.path,
      archivedInputSha256: createHash('sha256').update(archivedInput.content).digest('hex'),
      recordId: record.id,
      recordSha256: createHash('sha256')
        .update(
          JSON.stringify({
            id: record.id,
            kind: record.kind,
            name: record.name,
            genotype: record.fields.genotypeCanonical,
            tombstone: record.tombstone,
          })
        )
        .digest('hex'),
    };
    report.installId = readFileSync(join(profile, 'install-id'), 'utf8').trim();
    report.pid = app.process()?.pid;
    await page.screenshot({ path: test.info().outputPath('scientific-saves.png') });
    await app.close();
    expect(app.process()?.exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(limsFailures).toEqual([]);
    expect(
      replayRequests.filter((request) => request.status < 200 || request.status >= 300)
    ).toEqual([]);
    report.verdict = 'native_passed';
  } catch (error) {
    report.verdict = 'failed';
    report.error = String(error);
    await session?.page
      .screenshot({ path: test.info().outputPath('failure.png') })
      .catch(() => undefined);
    throw error;
  } finally {
    await session?.app.close().catch(() => undefined);
    report.pageErrors = errors;
    report.replayRequests = replayRequests;
    writeFileSync(
      test.info().outputPath('packaged-scientific-replay.json'),
      JSON.stringify(report, null, 2) + '\n'
    );
    workspace.cleanup();
  }
});
