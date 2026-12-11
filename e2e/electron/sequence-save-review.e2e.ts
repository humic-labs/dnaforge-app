// @electron-lane macos-gpu
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseGenBankFull, serializeGenBank } from '@waypoint/sequence-utils';
import { getRuntimeSourceFingerprint } from '../../apps/desktop/src/main/build-source-fingerprint';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { test, expect, openSequenceDocument, type Page } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { preserveTerminalClipboard } from './helpers/terminal-clipboard-snapshot';
import { withSequenceSaveReviewFault } from './helpers/sequence-save-review-fault';
import { gitDiffSha256 } from './helpers/git-diff-sha256';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

const reviewId = '259fd2dc-6e58-4894-a502-485e053c2362';
const repo = resolve('.');
const sourceContent = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const targetContent = readFileSync('test-fixtures/sequences/linear/sfgfp-cds.gb', 'utf8');
const sourceSequence = parseGenBankFull(sourceContent);
const targetSequence = parseGenBankFull(targetContent);
async function captureSource() {
  const git = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { maxBuffer: 32 * 1024 * 1024 });
  return {
    root: repo,
    commit: git(['rev-parse', 'HEAD']).toString().trim(),
    branch: git(['branch', '--show-current']).toString().trim(),
    diffSha256: await gitDiffSha256(repo),
    recipeSha256: createHash('sha256')
      .update(readFileSync(resolve(repo, 'e2e/electron/sequence-save-review.e2e.ts')))
      .digest('hex'),
    buildSourceFingerprint: getRuntimeSourceFingerprint(ELECTRON_APPLICATION_ROOT, 'test'),
  };
}
const changes = [
  {
    id: 'sequence-selection',
    state: 'Source is active after Target was mounted first; Select All pressed in Edit mode',
    note: 'The active source owns selection of all 2,686 bases.',
  },
  {
    id: 'assembly-keyboard',
    state: 'Managed public Golden Gate assembly in sequence view with Select All',
    note: 'Native keyboard selection in the managed assembly; behavior qualification remains separate.',
  },
  {
    id: 'joined-feature-ranges',
    state: 'Exact saved 3,403-base target; annotation drawer filtered by ori',
    note: 'The saved target retains the exact source prefix and both origin pieces.',
  },
  {
    id: 'save-hover-tooltip',
    state: 'Dirty source with Share tooltip visible above the Save toolbar',
    note: 'The Share tooltip remains visible above Save; native denial/retry has its own test.',
  },
  {
    id: 'chat-copy-tooltip',
    state: 'Synthetic transcript with copy information tooltip hovered; no copy or send performed',
    note: 'Synthetic transcript appearance only. No provider request, copy or send occurs.',
  },
  {
    id: 'saved-projection-error',
    state: 'Save wrote and committed the edited sequence; its LIMS notification failed',
    note: 'The saved file and Git commit remain durable while the workspace update failure is shown.',
  },
  {
    id: 'written-unverified-error',
    state: 'Fallback Save wrote the edited sequence; its checksum failed before acknowledgement',
    note: 'The message distinguishes the completed write from verification; the exact draft stays open.',
  },
] as const;

function products(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const path = join(root, entry.name);
    return entry.isDirectory()
      ? products(path)
      : entry.isFile() && entry.name.endsWith('.gb')
        ? [path]
        : [];
  });
}

async function prepare(page: Page, changeId: (typeof changes)[number]['id']) {
  const root = '/mock/test/workspace/save-review';
  const reviewSourceContent =
    changeId === 'joined-feature-ranges'
      ? serializeGenBank({
          ...sourceSequence,
          description: 'Synthetic joined-origin clipboard review based on NCBI L09137.2.',
          annotations: sourceSequence.annotations.map((annotation) =>
            annotation.name === 'ori'
              ? {
                  ...annotation,
                  start: 2315,
                  end: 217,
                  segments: [
                    { start: 2315, end: 2686 },
                    { start: 1, end: 217 },
                  ],
                  qualifiers: {
                    label: ['ori'],
                    note: ['Synthetic origin-spanning clipboard review annotation.'],
                  },
                }
              : annotation
          ),
        })
      : sourceContent;
  const reviewSourceSequence = parseGenBankFull(reviewSourceContent);
  const scenario: AppScenario = {
    dev: { scenarioId: `visual-save-${randomUUID()}`, initializeGit: true },
    workspace: {
      folders: [{ path: root, name: 'Save review' }],
      selectedPath: changeId === 'sequence-selection' ? `${root}/target.gb` : `${root}/source.gb`,
    },
    files: { [`${root}/source.gb`]: reviewSourceContent, [`${root}/target.gb`]: targetContent },
    sequences: {
      'fixture:source': { ...reviewSourceSequence, id: 'fixture:source' },
      'fixture:target': { ...targetSequence, id: 'fixture:target' },
    },
    sequenceSources: {
      'fixture:source': { sourcePath: `${root}/source.gb`, name: 'Source' },
      'fixture:target': { sourcePath: `${root}/target.gb`, name: 'Target' },
    },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:source',
          label: 'Source',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:source' },
        },
        {
          type: 'sequence',
          entityId: 'fixture:target',
          label: 'Target',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:target' },
        },
      ],
      activeTabIndex: changeId === 'sequence-selection' ? 1 : 0,
      layout: 'single',
    },
  };
  if (changeId === 'chat-copy-tooltip') {
    scenario.canvas = {
      tabs: [{ type: 'chat', entityId: 'visual-chat', label: 'Tooltip review' }],
      activeTabIndex: 0,
      layout: 'single',
    };
    scenario.chat = {
      conversationId: 'visual-chat',
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      messages: [
        {
          id: 'visual-user',
          role: 'user',
          content: 'Show a short synthetic review example.',
          createdAt: 1700000000000,
        },
        {
          id: 'visual-assistant',
          role: 'assistant',
          content: 'This is a synthetic transcript used only to review the copy tooltip.',
          createdAt: 1700000001000,
        },
      ],
    };
  }
  await page.evaluate(async (input) => {
    const scenarios = window.__scenarios;
    if (!scenarios) throw new Error('Native scenario bridge is unavailable');
    await scenarios.applyScenarioDev(input);
  }, scenario);
  const mountedRoot = (await mountedScenarioFolder(page, 'Save review')).path;
  const provenance = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
  if (!provenance.userDataPath) throw new Error('Native review profile is unavailable');
  expect(
    realpathSync(mountedRoot).startsWith(
      `${realpathSync(provenance.userDataPath)}/managed-workspaces/`
    )
  ).toBe(true);
  const materialized = products(mountedRoot).map((path) => ({
    path,
    sequence: parseGenBankFull(readFileSync(path, 'utf8')).sequence,
  }));
  const source = materialized.find((file) => file.sequence === sourceSequence.sequence)?.path;
  const target = materialized.find((file) => file.sequence === targetSequence.sequence)?.path;
  if (!source || !target) throw new Error('Normally materialized review products are missing');
  const devPanel = page.getByTestId('devpanel');
  if ((await devPanel.getAttribute('data-open')) === 'true')
    await devPanel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(devPanel).toHaveAttribute('data-open', 'false');
  return { source, target };
}

async function edit(page: Page) {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.mouse.move(20, 20);
}

for (const theme of ['light', 'dark'] as const) {
  for (const change of changes) {
    const failureState =
      change.id === 'saved-projection-error' || change.id === 'written-unverified-error';
    const phase =
      failureState && process.env.DNAFORGE_SAVE_ERROR_REVIEW_PHASE === 'before'
        ? 'before'
        : 'after';
    test(`Save ${phase === 'before' ? 'Before' : 'After'} review ${change.id} ${theme}`, async ({
      noWorkspacePage: page,
      noWorkspaceElectronApp: app,
    }, info) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const source = await captureSource();
      if (process.env.GITHUB_SHA) expect(source.commit).toBe(process.env.GITHUB_SHA);
      const provenance = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
      const profile = await page.evaluate(() => window.electronAPI.runtime.getProfile());
      expect(provenance.kind).toBe('electron-main');
      expect(profile.scenarioMutationAllowed).toBe(true);
      expect(provenance.buildSourceFingerprint).toBe(
        getRuntimeSourceFingerprint(ELECTRON_APPLICATION_ROOT, 'test')
      );
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: 1200,
        height: 800,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await page.getByTestId('settings-button').click();
      await page
        .getByTestId('settings-nav')
        .getByRole('button', { name: 'Appearance', exact: true })
        .click();
      await page.getByTestId(`theme-toggle-${theme}`).click();
      await expect(page.getByTestId(`theme-toggle-${theme}`)).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await page.getByTestId('files-button').click();
      const files = await prepare(page, change.id);
      if (change.id === 'chat-copy-tooltip') {
        await expect(
          page.getByText('This is a synthetic transcript used only to review the copy tooltip.', {
            exact: true,
          })
        ).toBeVisible();
        const copy = page.getByTestId('copy-thread-surface').getByTestId('copy-thread-button');
        await expect(copy).toBeVisible();
        await copy.hover();
        await expect(
          page.getByRole('tooltip').filter({ hasText: 'Right-click to copy with metadata' })
        ).toBeVisible();
      } else if (failureState) {
        const active = await openSequenceDocument(page, files.source);
        const repositoryRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
          cwd: dirname(files.source),
          encoding: 'utf8',
        }).trim();
        const countCommits = () =>
          Number(
            execFileSync('git', ['rev-list', '--count', 'HEAD'], {
              cwd: repositoryRoot,
              encoding: 'utf8',
            }).trim()
          );
        const originalCommits = countCommits();
        await edit(page);
        await page.keyboard.press('Home');
        await page.keyboard.type('AT');
        const expectedSequence = `AT${sourceSequence.sequence}`;
        await expect
          .poll(() =>
            page.evaluate(
              (id) => window.__test?.getSequenceStore().sequences[id]?.sequence,
              active.documentId
            )
          )
          .toBe(expectedSequence);
        await withSequenceSaveReviewFault(
          page,
          app,
          {
            documentId: active.documentId,
            sourcePath: files.source,
            kind: change.id === 'saved-projection-error' ? 'projection' : 'write-receipt',
          },
          async () => {
            await page.getByTestId('edit-mode-save-btn').click();
            await expect
              .poll(() => parseGenBankFull(readFileSync(files.source, 'utf8')).sequence)
              .toBe(expectedSequence);
            if (change.id === 'saved-projection-error') {
              await expect.poll(countCommits).toBe(originalCommits + 1);
              if (phase === 'after') {
                await expect(
                  page.getByText(
                    `${basename(files.source)} was saved, but the project could not finish updating. Reopen the document to check the saved content.`,
                    { exact: true }
                  )
                ).toBeVisible();
              } else {
                await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
                await expect(
                  page.getByText(/was saved, but the project could not finish updating/)
                ).toHaveCount(0);
              }
            } else {
              await expect(
                page.getByText(
                  phase === 'after'
                    ? `${basename(files.source)} was written, but Save could not verify it. Your changes remain open. Try Save again.`
                    : `Couldn't save ${basename(files.source)}. Your changes are still open. Try saving again, or discard your changes.`,
                  { exact: true }
                )
              ).toBeVisible();
              expect(countCommits()).toBe(originalCommits);
              expect(
                await page.evaluate(
                  (id) => window.__test?.getSequenceStore().dirtyPaths[id],
                  active.documentId
                )
              ).toBe(true);
              await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
            }
          }
        );
      } else if (change.id === 'assembly-keyboard') {
        await page.evaluate(() => {
          const scenarios = window.__scenarios;
          if (!scenarios) throw new Error('Native scenario bridge is unavailable');
          return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
        });
        await page.getByTestId('sequence-renderer-visibility-sequence').click();
        await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
        await page.mouse.move(20, 20);
        await page.keyboard.press('ControlOrMeta+a');
      } else {
        if (change.id === 'sequence-selection') {
          await expect(page.getByTestId('sequence-info-bar')).toContainText(
            `${targetSequence.sequence.length} bp`
          );
          await expect(page.getByTestId('sequence-scroll-container')).toBeVisible();
        }
        const first = await openSequenceDocument(page, files.source);
        if (change.id === 'sequence-selection') {
          await page.getByTestId(`tab-${first.tabId}`).hover();
          await page.getByTestId(`tab-close-${first.tabId}`).click();
          await expect(page.getByTestId(`tab-${first.tabId}`)).toHaveCount(0);
          await page.keyboard.press('ControlOrMeta+a');
          await expect(page.locator('[data-testid="selection-length"]:visible')).toHaveText(
            `${targetSequence.sequence.length} bp`
          );
          await page.keyboard.press('Escape');
          await expect(page.locator('[data-testid="selection-length"]:visible')).toHaveCount(0);
        }
        const active = await openSequenceDocument(page, files.source);
        await edit(page);
        if (change.id === 'save-hover-tooltip') {
          await page.keyboard.type('AT');
          await page.getByTestId('deep-share-button').hover();
          await expect(
            page.getByRole('tooltip').filter({ hasText: 'Sign in before creating a Deep Share.' })
          ).toBeVisible();
        } else {
          await page.keyboard.press('ControlOrMeta+a');
          await expect
            .poll(() =>
              page.evaluate((id) => {
                const bridge = window.__test;
                if (!bridge) throw new Error('Native sequence test bridge is unavailable');
                return bridge.getSequenceStore().drafts[id]?.selection;
              }, active.documentId)
            )
            .toEqual({ start: 0, end: 2685 });
          if (change.id === 'joined-feature-ranges') {
            const custody = await preserveTerminalClipboard({
              ownedTexts: [sourceSequence.sequence],
            });
            const captured = await Promise.allSettled([
              (async () => {
                expect(
                  await page.evaluate(() => Boolean(window.getSelection()?.toString().trim()))
                ).toBe(false);
                await page.keyboard.press('ControlOrMeta+c');
                await expect
                  .poll(() =>
                    page.evaluate(
                      ({ text, id }) => {
                        const bridge = window.__test;
                        if (!bridge) throw new Error('Native sequence test bridge is unavailable');
                        const copied = bridge.getRichSequenceClipboard();
                        return copied?.sequence === text && copied.sourceId === id;
                      },
                      { text: sourceSequence.sequence, id: active.documentId }
                    )
                  )
                  .toBe(true);
                await custody.claimSyntheticText(sourceSequence.sequence);
                const target = await openSequenceDocument(page, files.target);
                await edit(page);
                expect(
                  await page.evaluate((id) => {
                    const bridge = window.__test;
                    if (!bridge) throw new Error('Native sequence test bridge is unavailable');
                    return bridge.getSequenceStore().drafts[id]?.cursor;
                  }, target.documentId)
                ).toBe(0);
                await page.keyboard.press('Home');
                await page.keyboard.press('ControlOrMeta+v');
                await page.getByTestId('edit-mode-save-btn').click();
                await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
                const saved = parseGenBankFull(readFileSync(files.target, 'utf8'));
                expect(saved.sequence).toBe(
                  sourceSequence.sequence.toUpperCase() + targetSequence.sequence
                );
                expect(
                  saved.annotations
                    .filter((annotation) => annotation.name === 'ori')
                    .map(({ start, end }) => ({ start, end }))
                    .sort((a, b) => a.start - b.start)
                ).toEqual([
                  { start: 1, end: 217 },
                  { start: 2315, end: 2686 },
                ]);
                await page.getByTestId('toolbar-auto-annotate').click();
                await page.getByPlaceholder('Search annotations...').fill('ori');
                await page.mouse.move(20, 20);
              })(),
            ]);
            const restored = await Promise.allSettled([custody()]);
            await info.attach('clipboard-custody', {
              body: JSON.stringify(custody.result),
              contentType: 'application/json',
            });
            const failures = [...captured, ...restored]
              .filter((result) => result.status === 'rejected')
              .map((result) => result.reason);
            if (failures.length)
              throw new AggregateError(failures, 'Review or clipboard custody failed');
          }
        }
      }
      await page.evaluate(() => document.fonts.ready);
      const context = await page.evaluate(() => ({
        runtime: 'electron',
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        viewport: { width: innerWidth, height: innerHeight },
        devicePixelRatio,
      }));
      expect(context).toEqual({
        runtime: 'electron',
        theme,
        viewport: { width: 1200, height: 800 },
        devicePixelRatio: 2,
      });
      const image = await page.screenshot({
        path: info.outputPath(`${phase}.png`),
        animations: 'disabled',
        scale: 'device',
      });
      await info.attach(`${phase}-image`, { body: image, contentType: 'image/png' });
      expect(await captureSource()).toEqual(source);
      expect(errors).toEqual([]);
      const receipt = {
        reviewId,
        change: `${change.id}-${theme}`,
        phase,
        state: change.state,
        note: change.note,
        source,
        context: { ...context, state: change.state },
        provenance,
        githubRunId: process.env.GITHUB_RUN_ID ?? null,
        githubSha: process.env.GITHUB_SHA ?? null,
        image: `${phase}.png`,
        sha256: createHash('sha256').update(image).digest('hex'),
        capturedAt: new Date().toISOString(),
      };
      writeFileSync(
        info.outputPath(`${phase}-capture.json`),
        JSON.stringify(receipt, null, 2) + '\n'
      );
      await info.attach(`${phase}-capture`, {
        path: info.outputPath(`${phase}-capture.json`),
        contentType: 'application/json',
      });
    });
  }
}
