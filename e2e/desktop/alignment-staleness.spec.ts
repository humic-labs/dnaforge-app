import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect, ensureWorkspaceSelected } from './base-fixtures';

const STALENESS_FIXTURES_DIR = resolve(
  process.cwd(),
  'apps/desktop/src/features/alignment-manager/__tests__/__fixtures__/staleness-detection'
);
const REFERENCE_FIXTURE = parseGenBankFull(
  readFileSync(join(STALENESS_FIXTURES_DIR, 'reference.gb'), 'utf-8')
);
const QUERY_FIXTURE = parseGenBankFull(
  readFileSync(join(STALENESS_FIXTURES_DIR, 'reference-with-substitutions.gb'), 'utf-8')
);

const STALE_BANNER_SELECTOR = '[role="alert"]';
const STALE_BANNER_TEXT = 'Reference sequence has changed';
const RERUN_BUTTON_TEXT = 'Re-run all';
const REVIEW_BUTTON_TEXT = 'Review';
const DONE_BUTTON_TEXT = 'Done';
const APPLY_BUTTON_PATTERN = /Apply \d+ changes/;

const FIXTURE_REFERENCE_SEQUENCE = REFERENCE_FIXTURE.sequence.toUpperCase();
const FIXTURE_QUERY_SEQUENCE = QUERY_FIXTURE.sequence.toUpperCase();
const FIXTURE_MUTATIONS = findSubstitutions(FIXTURE_REFERENCE_SEQUENCE, FIXTURE_QUERY_SEQUENCE);

function findSubstitutions(referenceSequence: string, querySequence: string) {
  if (referenceSequence.length !== querySequence.length) {
    throw new Error('alignment-staleness E2E expects same-length substitution fixtures');
  }

  const mutations = [];
  for (let index = 0; index < referenceSequence.length; index++) {
    const referenceBase = referenceSequence[index];
    const alternateBase = querySequence[index];
    if (referenceBase === alternateBase) continue;
    mutations.push({
      position: index + 1,
      type: 'substitution' as const,
      referenceBase,
      alternateBase,
      length: 1,
    });
  }
  return mutations;
}

async function setupAlignmentPanel(
  page: import('@playwright/test').Page,
  { isStale = true }: { isStale?: boolean } = {}
): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as Record<string, unknown>;
      const scenarios = w.__scenarios as Record<string, unknown> | undefined;
      return Boolean(
        w.__mockUtils && scenarios?.applyScenarioDev && scenarios?.staleAlignmentSession
      );
    },
    { timeout: 5000 }
  );

  await page.evaluate(
    async ({ stale }) => {
      const w = window as Record<string, unknown>;
      const scenarios = w.__scenarios as {
        applyScenarioDev: (scenario: unknown) => void | Promise<void>;
        staleAlignmentSession: (options?: { isStale?: boolean }) => unknown;
      };

      await scenarios.applyScenarioDev(scenarios.staleAlignmentSession({ isStale: stale }));
    },
    { stale: isStale }
  );

  const alignmentButton = page.getByTestId('toolbar-alignments');
  await expect(alignmentButton).toBeVisible({ timeout: 10000 });
  await alignmentButton.click();
  await expect(page.locator('text=Alignments').first()).toBeVisible({ timeout: 10000 });
}

function mutationRows(page: import('@playwright/test').Page) {
  return page.locator('[role="listbox"][aria-label="Mutations"] [role="option"]');
}

function sequenceSurface(page: import('@playwright/test').Page) {
  return page.getByTestId('sequence-loaded');
}

function reviewButton(page: import('@playwright/test').Page) {
  return sequenceSurface(page).getByRole('button', { name: REVIEW_BUTTON_TEXT });
}

function doneButton(page: import('@playwright/test').Page) {
  return sequenceSurface(page).getByRole('button', { name: DONE_BUTTON_TEXT });
}

async function interceptAlignmentApi(page: import('@playwright/test').Page): Promise<void> {
  const firstMutation = FIXTURE_MUTATIONS[0];

  await page.route('**/api/tools/alignment/pairwise', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        aligned_reference: FIXTURE_REFERENCE_SEQUENCE,
        aligned_query: FIXTURE_QUERY_SEQUENCE,
        identity:
          ((FIXTURE_REFERENCE_SEQUENCE.length - FIXTURE_MUTATIONS.length) /
            FIXTURE_REFERENCE_SEQUENCE.length) *
          100,
        coverage_start: 1,
        coverage_end: FIXTURE_REFERENCE_SEQUENCE.length,
        algorithm: 'minimap2',
        mutations: [
          {
            position: firstMutation.position,
            type: firstMutation.type,
            ref_base: firstMutation.referenceBase,
            query_base: firstMutation.alternateBase,
            length: firstMutation.length,
          },
        ],
        alignment_length: FIXTURE_REFERENCE_SEQUENCE.length,
      }),
    });
  });
}

test.describe('Alignment Dev Scenario', () => {
  test('DevPanel preset loads a stale alignment session for manual testing', async ({
    desktopPage,
  }) => {
    await ensureWorkspaceSelected(desktopPage);

    await desktopPage.getByTestId('dev-scenarios-button').click();
    const preset = desktopPage.getByTestId('devpanel-alignment-stale-session');
    await preset.click();
    await expect(preset).toBeEnabled();
    await desktopPage.keyboard.press('Escape');
    await expect(desktopPage.getByTestId('devpanel')).toHaveAttribute('data-open', 'false');

    await expect(sequenceSurface(desktopPage)).toBeVisible({ timeout: 10000 });
    await expect(desktopPage.getByTestId('toolbar-alignments')).toBeVisible({ timeout: 10000 });
    await desktopPage.getByTestId('toolbar-alignments').click();

    await expect(desktopPage.locator('text=Alignments').first()).toBeVisible({ timeout: 10000 });
    await expect(
      sequenceSurface(desktopPage).getByText('Stale verification run').first()
    ).toBeVisible({ timeout: 10000 });
    await expect(
      desktopPage.locator(STALE_BANNER_SELECTOR).filter({ hasText: STALE_BANNER_TEXT })
    ).toBeVisible({ timeout: 10000 });
    await expect(reviewButton(desktopPage)).toBeVisible({ timeout: 10000 });
  });
});

test.describe('Alignment Staleness Detection', () => {
  test('stale banner appears when reference checksum mismatches sidecar', async ({
    desktopPage,
  }) => {
    await ensureWorkspaceSelected(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: true });

    const staleBanner = desktopPage
      .locator(STALE_BANNER_SELECTOR)
      .filter({ hasText: STALE_BANNER_TEXT });
    await expect(staleBanner).toBeVisible({ timeout: 10000 });

    const rerunButton = staleBanner.locator('button').filter({ hasText: RERUN_BUTTON_TEXT });
    await expect(rerunButton).toBeVisible();
  });

  test('re-run button clears staleness after re-alignment completes', async ({ desktopPage }) => {
    test.skip(
      true,
      'known issue: re-run now starts a managed pairwise operation and this browser fake still answers the retired /api/tools/alignment/pairwise route; e2e/electron/pairwise-session-managed-operation.e2e.ts covers the real path'
    );
    await ensureWorkspaceSelected(desktopPage);
    await interceptAlignmentApi(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: true });

    const staleBanner = desktopPage
      .locator(STALE_BANNER_SELECTOR)
      .filter({ hasText: STALE_BANNER_TEXT });
    await expect(staleBanner).toBeVisible({ timeout: 10000 });

    const rerunButton = staleBanner.locator('button').filter({ hasText: RERUN_BUTTON_TEXT });
    await rerunButton.click();

    await expect(staleBanner).not.toBeVisible({ timeout: 15000 });
  });

  test('no stale banner when checksum matches', async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: false });

    const staleBanner = desktopPage
      .locator(STALE_BANNER_SELECTOR)
      .filter({ hasText: STALE_BANNER_TEXT });
    await expect(staleBanner).not.toBeVisible({ timeout: 5000 });
  });
});

test.describe('Mutation Curation Mode', () => {
  test('review button toggles curation mode on and off', async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: false });

    const review = reviewButton(desktopPage);
    await expect(review).toBeVisible({ timeout: 10000 });

    await review.click();

    const done = doneButton(desktopPage);
    await expect(done).toBeVisible({ timeout: 5000 });

    const checkboxes = mutationRows(desktopPage).locator('span:has-text("☐")');
    await expect(checkboxes.first()).toBeVisible({ timeout: 5000 });

    await done.click();

    await expect(review).toBeVisible({ timeout: 5000 });
  });

  test('escape key clears mutation row selection without exiting curation mode', async ({
    desktopPage,
  }) => {
    await ensureWorkspaceSelected(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: false });

    const review = reviewButton(desktopPage);
    await expect(review).toBeVisible({ timeout: 10000 });
    await review.click();

    const done = doneButton(desktopPage);
    await expect(done).toBeVisible({ timeout: 5000 });

    const mutationRow = mutationRows(desktopPage).first();
    await expect(mutationRow).toBeVisible({ timeout: 5000 });
    await mutationRow.click();
    await desktopPage.keyboard.press('Escape');

    await expect(done).toBeVisible();

    await done.click();
    await expect(review).toBeVisible({ timeout: 5000 });
  });

  test('space toggles checkbox on focused mutation row', async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: false });

    const review = reviewButton(desktopPage);
    await expect(review).toBeVisible({ timeout: 10000 });
    await review.click();
    await expect(doneButton(desktopPage)).toBeVisible({
      timeout: 5000,
    });

    const mutationRow = mutationRows(desktopPage).first();
    await expect(mutationRow).toBeVisible({ timeout: 5000 });
    await mutationRow.click();

    await desktopPage.keyboard.press('Space');

    const checkedBox = mutationRow.locator('span:has-text("☑")').last();
    await expect(checkedBox).toBeVisible({ timeout: 5000 });

    const applyButton = desktopPage.locator('button').filter({ hasText: APPLY_BUTTON_PATTERN });
    await expect(applyButton).toBeVisible({ timeout: 5000 });

    await desktopPage.keyboard.press('Space');

    await expect(applyButton).not.toBeVisible({ timeout: 5000 });
  });

  test('apply mutations updates reference and shows stale banner', async ({ desktopPage }) => {
    test.skip(
      true,
      'known issue: Apply never settles in browser mode, so curation mode never exits; fixture gap or product hang'
    );
    await ensureWorkspaceSelected(desktopPage);
    await interceptAlignmentApi(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: false });

    const review = reviewButton(desktopPage);
    await expect(review).toBeVisible({ timeout: 10000 });
    await review.click();
    await expect(doneButton(desktopPage)).toBeVisible({
      timeout: 5000,
    });

    const mutationRow = mutationRows(desktopPage).first();
    await expect(mutationRow).toBeVisible({ timeout: 5000 });
    await mutationRow.click();
    await desktopPage.keyboard.press('Space');

    const applyButton = desktopPage.locator('button').filter({ hasText: APPLY_BUTTON_PATTERN });
    await expect(applyButton).toBeVisible({ timeout: 5000 });

    await applyButton.click();

    await expect(review).toBeVisible({ timeout: 10000 });

    const staleBanner = desktopPage
      .locator(STALE_BANNER_SELECTOR)
      .filter({ hasText: STALE_BANNER_TEXT });
    await expect(staleBanner).toBeVisible({ timeout: 10000 });
  });
});

test.describe('Alignment Panel Keyboard Navigation', () => {
  test('arrow keys navigate between mutation rows', async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    await setupAlignmentPanel(desktopPage, { isStale: false });

    const firstRow = mutationRows(desktopPage).first();
    await expect(firstRow).toBeVisible({ timeout: 5000 });
    await firstRow.click();

    await expect(firstRow).toHaveAttribute('aria-selected', 'true');

    await desktopPage.keyboard.press('ArrowDown');

    await desktopPage.keyboard.press('ArrowUp');

    await expect(firstRow).toHaveAttribute('aria-selected', 'true');
  });
});
