import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const SEARCH_FILE_PATH = '/mock/test/workspace/plasmid.gb';

const MOCK_GENBANK = `LOCUS       pSearchTest              120 bp    DNA     circular SYN 01-JAN-2026
DEFINITION  Search test plasmid.
FEATURES             Location/Qualifiers
     CDS             10..60
                     /label="GFP"
                     /gene="gfp"
                     /translation="MSKGEELFTGVVPILVELDG"
     CDS             complement(70..110)
                     /label="KanR"
                     /gene="kanR"
     misc_feature    5..25
                     /label="T7 Promoter"
                     /note="T7 promoter region"
ORIGIN
        1 atcgatcgat atgagcaagg gcgaggagct gttcaccggg gtggtgccca tcctggtcga
       61 gctggacggc atcgatcgat cgatcgacta gctagctagc tagctagcta gctagctagc
//
`;

async function openGenBankFile(page: import('@playwright/test').Page): Promise<void> {
  await ensureWorkspaceSelected(page);

  await page.evaluate(
    ({ path, content }) => {
      const w = window as Record<string, unknown>;
      const mockUtils = w.__mockUtils as
        | { setMockFileContent: (path: string, content: string) => void }
        | undefined;
      if (mockUtils) {
        mockUtils.setMockFileContent(path, content);
      }
    },
    { path: SEARCH_FILE_PATH, content: MOCK_GENBANK }
  );

  const gbFile = page.locator(
    `[data-testid="file-tree-item"][data-entry-path="${SEARCH_FILE_PATH}"]`
  );
  await expect(gbFile).toBeVisible({ timeout: 15000 });
  await gbFile.dblclick();

  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await expect(canvas).toBeVisible({ timeout: 10000 });

  await page.waitForFunction(
    () => {
      const testBridge = (
        window as unknown as {
          __test?: { getLoadedSequences?: () => { activeDocumentId: string | null } };
        }
      ).__test;
      const documentId = testBridge?.getLoadedSequences?.().activeDocumentId;
      const harness = (
        window as unknown as {
          __testHarness?: {
            getSequence: (documentId: string) => {
              length: number;
              annotations: Array<{ name: string; type: string }>;
            } | null;
          };
        }
      ).__testHarness;
      const seq = documentId ? harness?.getSequence(documentId) : null;
      return (
        seq?.length === 120 &&
        seq.annotations.some((annotation) => annotation.name === 'GFP') &&
        seq.annotations.some((annotation) => annotation.name === 'T7 Promoter')
      );
    },
    undefined,
    { timeout: 15000 }
  );

  await page.waitForFunction(
    () =>
      (
        window as unknown as {
          __waypointCommandDebug?: () => { activeScopes: string[] };
        }
      )
        .__waypointCommandDebug?.()
        .activeScopes.includes('tab.sequence') === true,
    undefined,
    { timeout: 5000 }
  );
}

function findBar(page: import('@playwright/test').Page) {
  return page.locator('[role="search"][aria-label="Find in sequence"]');
}

function findInput(page: import('@playwright/test').Page) {
  return page.locator('[aria-label="Search pattern"]');
}

function matchCounter(page: import('@playwright/test').Page) {
  return page.locator('[aria-live="polite"]');
}

async function expectMatchCounter(page: import('@playwright/test').Page): Promise<string> {
  const counter = matchCounter(page);
  await expect(counter).toHaveText(/\d+ of \d+/, { timeout: 5000 });
  return (await counter.textContent()) ?? '';
}

function modePill(page: import('@playwright/test').Page) {
  return page.getByRole('button', { name: /Search mode: (DNA bases|AA and features)/ });
}

async function dispatchFindShortcut(
  page: import('@playwright/test').Page,
  options: { shiftKey?: boolean } = {}
): Promise<void> {
  await page.evaluate((shiftKey) => {
    const navigatorWithPlatformData = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    const platformName =
      navigator.platform || navigatorWithPlatformData.userAgentData?.platform || '';
    const isMac = /Mac|iPhone|iPad|iPod/i.test(platformName);
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: isMac,
        ctrlKey: !isMac,
        shiftKey,
        bubbles: true,
      })
    );
  }, options.shiftKey === true);
}

async function pressFind(page: import('@playwright/test').Page): Promise<void> {
  await dispatchFindShortcut(page);
}

async function pressWorkspaceSearch(page: import('@playwright/test').Page): Promise<void> {
  await dispatchFindShortcut(page, { shiftKey: true });
}

async function openFindAA(page: import('@playwright/test').Page): Promise<void> {
  await pressFind(page);
  await expect(findBar(page)).toBeVisible({ timeout: 3000 });
  await modePill(page).click();
  await expect(modePill(page)).toHaveText('AA+');
}

test.describe('Find in Sequence', () => {
  test('Cmd+F opens FindBar in nucleotide mode with focused input', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);

    await expect(findBar(desktopPage)).toBeVisible({ timeout: 3000 });

    const input = findInput(desktopPage);
    await expect(input).toBeFocused();

    await expect(modePill(desktopPage)).toHaveText('DNA');

    await expect(input).toHaveAttribute('placeholder', 'Search DNA bases...');
  });

  test('Cmd+Shift+F opens workspace search instead of AA FindBar mode', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressWorkspaceSearch(desktopPage);

    await expect(desktopPage.getByPlaceholder('Search pages, sequences, primers...')).toBeVisible({
      timeout: 3000,
    });
    await expect(desktopPage.getByPlaceholder('Search AA or features...')).toHaveCount(0);
  });

  test('@evidence workspace search shortcut remains distinct from AA Find', async ({
    desktopPage,
  }) => {
    await openGenBankFile(desktopPage);

    await pressWorkspaceSearch(desktopPage);

    await expect(desktopPage.getByPlaceholder('Search pages, sequences, primers...')).toBeVisible({
      timeout: 3000,
    });
    await expect(desktopPage.getByPlaceholder('Search AA or features...')).toHaveCount(0);
  });

  test('AA mode remains available from the FindBar mode pill', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await openFindAA(desktopPage);

    await expect(findInput(desktopPage)).toHaveAttribute('placeholder', 'Search AA or features...');
  });

  test('Escape closes FindBar', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await expect(findBar(desktopPage)).toBeVisible();

    await findInput(desktopPage).fill('ATG');
    await expect(findInput(desktopPage)).toHaveValue('ATG');
    await waitForPaintFlush(desktopPage, 2);

    await desktopPage.keyboard.press('Escape');
    await expect(findBar(desktopPage)).not.toBeVisible({ timeout: 3000 });
  });

  test('Cmd+F when open in AA mode switches to DNA mode', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await openFindAA(desktopPage);

    await pressFind(desktopPage);
    await expect(modePill(desktopPage)).toHaveText('DNA');
    await expect(findInput(desktopPage)).toBeFocused();
  });

  test('clicking mode pill toggles between DNA and AA', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await expect(modePill(desktopPage)).toHaveText('DNA');

    await modePill(desktopPage).click();
    await expect(modePill(desktopPage)).toHaveText('AA+');

    await modePill(desktopPage).click();
    await expect(modePill(desktopPage)).toHaveText('DNA');
  });

  test('close button closes FindBar', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await expect(findBar(desktopPage)).toBeVisible();

    const closeBtn = desktopPage.locator('[aria-label="Close find bar"]');
    await closeBtn.click();

    await expect(findBar(desktopPage)).not.toBeVisible({ timeout: 3000 });
  });

  test('typing nucleotide query shows match count', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('ATG');

    const text = await expectMatchCounter(desktopPage);
    expect(text).toMatch(/\d+ of \d+/);
  });

  test('Enter cycles to next match', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('ATG');

    const counter = matchCounter(desktopPage);
    const initialText = await expectMatchCounter(desktopPage);

    const initialMatch = initialText.match(/(\d+) of (\d+)/);
    expect(initialMatch, 'match counter should be "N of M"').toBeTruthy();
    const initialIdx = parseInt(initialMatch![1], 10);
    const total = parseInt(initialMatch![2], 10);

    await desktopPage.keyboard.press('Enter');
    if (total > 1) {
      await expect(counter).toHaveText(new RegExp(`^${initialIdx + 1} of ${total}\\b`));
    } else {
      await expect(counter).toHaveText(/1 of 1/);
    }
  });

  test('Shift+Enter goes to previous match', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('ATG');
    await expectMatchCounter(desktopPage);

    const counter = matchCounter(desktopPage);
    const beforeEnter = await expectMatchCounter(desktopPage);
    const beforeMatch = beforeEnter.match(/(\d+) of (\d+)/);
    expect(beforeMatch, 'match counter should be "N of M"').toBeTruthy();
    const beforeIdx = parseInt(beforeMatch![1], 10);
    const total = parseInt(beforeMatch![2], 10);

    await desktopPage.keyboard.press('Enter');
    if (total > 1) {
      const nextIdx = beforeIdx === total ? 1 : beforeIdx + 1;
      await expect(counter).toHaveText(new RegExp(`^${nextIdx} of ${total}\\b`));
      await desktopPage.keyboard.press('Shift+Enter');
      await expect(counter).toHaveText(new RegExp(`^${beforeIdx} of ${total}\\b`));
    }
  });

  test('no matches shows "No matches"', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('AAACCCGGGTTT');

    await expect(matchCounter(desktopPage)).toHaveText('No matches', { timeout: 5000 });
  });

  test('invalid IUPAC pattern shows "Invalid pattern"', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('ATG[[');

    await expect(matchCounter(desktopPage)).toHaveText('Invalid pattern', { timeout: 5000 });
  });

  test('annotation name search finds GFP', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await openFindAA(desktopPage);
    await findInput(desktopPage).fill('GFP');

    const text = await expectMatchCounter(desktopPage);
    expect(text).toMatch(/\d+ of \d+/);
  });

  test('annotation search finds T7 Promoter', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await openFindAA(desktopPage);
    await findInput(desktopPage).fill('T7');

    const text = await expectMatchCounter(desktopPage);
    expect(text).toMatch(/\d+ of \d+/);
  });

  test('IUPAC ambiguity query matches degenerate positions', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('ATGWSC');

    const text = await expectMatchCounter(desktopPage);
    expect(text).toMatch(/\d+ of \d+/);
  });

  test('nav buttons cycle through matches', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await pressFind(desktopPage);
    await findInput(desktopPage).fill('ATG');

    const counter = matchCounter(desktopPage);
    const initialText = await expectMatchCounter(desktopPage);
    const initial = initialText?.match(/(\d+) of (\d+)/);

    if (initial && parseInt(initial[2]) > 1) {
      const nextBtn = desktopPage.locator('[aria-label="Next match"]');
      await nextBtn.click();
      await expect.poll(async () => counter.textContent()).toMatch(/2 of \d+/);

      const prevBtn = desktopPage.locator('[aria-label="Previous match"]');
      await prevBtn.click();
      await expect.poll(async () => counter.textContent()).toMatch(/1 of \d+/);
    }
  });
});
