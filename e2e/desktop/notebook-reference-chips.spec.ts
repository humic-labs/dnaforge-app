import { expect, test } from './scenario-fixtures';

const REFS = [
  {
    label: 'pUC19',
    entityType: 'sequence',
    entityId: 'ent-puc19',
    path: 'sequences/vectors/pUC19.gb',
  },
  {
    label: 'E1010m (mRFP)',
    entityType: 'sequence',
    entityId: 'sequences/kits/moclo-cidar/E1010m_CD.gb',
  },
  { label: 'hand-entered oligo', entityType: 'primer', entityId: 'p1', path: null },
];

async function seed(page: import('@playwright/test').Page) {
  await page.waitForFunction(() => Boolean((window as never as { __test?: unknown }).__test), {
    timeout: 20_000,
  });
  await page.evaluate(async (refs) => {
    const bridge = (
      window as never as {
        __test: { seedNotebookReferencePage: (i: unknown) => Promise<string> };
      }
    ).__test;
    await bridge.seedNotebookReferencePage({ title: 'Reference chips', refs });
  }, REFS);
  await page.waitForSelector('.ProseMirror', { timeout: 20_000 });
}

test.describe('reference chips in the real editor', () => {
  test('every seeded reference renders a chip', async ({ desktopPage }) => {
    await seed(desktopPage);

    const chips = desktopPage.locator('[data-testid="mention-chip"]');
    await expect(chips).toHaveCount(REFS.length);
    await expect(chips.nth(0)).toContainText('pUC19');
    await expect(chips.nth(1)).toContainText('E1010m');
  });

  test('a chip is a SPAN inside the paragraph, not a hoisted div', async ({ desktopPage }) => {
    await seed(desktopPage);

    const chip = desktopPage.locator('[data-testid="mention-chip"]').first();
    await chip.waitFor();

    expect(await chip.evaluate((el) => el.tagName.toLowerCase())).toBe('span');
    expect(await chip.evaluate((el) => Boolean(el.closest('p')))).toBe(true);
    await expect(chip).toHaveClass(/entity-reference-chip/);
  });

  test('the surrounding sentence stays intact around the chips', async ({ desktopPage }) => {
    await seed(desktopPage);

    const paragraph = desktopPage.locator('.ProseMirror p').first();
    const text = await paragraph.innerText();

    expect(text).toContain('Parts used:');
    expect(text.trimEnd().endsWith('.')).toBe(true);
  });

  test('a chip keeps the .mention class the CSS and hover plugin need', async ({ desktopPage }) => {
    await seed(desktopPage);
    await expect(desktopPage.locator('[data-testid="mention-node"]').first()).toHaveClass(
      /mention/
    );
  });

  test('uses the registered SVG and the shared label-first chip order', async ({ desktopPage }) => {
    await seed(desktopPage);
    const chip = desktopPage.locator('[data-testid="mention-chip"]').first();
    await expect(chip.locator('svg')).toHaveCount(1);
    await expect(chip).not.toContainText('🧬');
    expect(
      await chip.evaluate((element) => Array.from(element.children).map((child) => child.className))
    ).toEqual(['entity-reference-chip__label', 'entity-reference-chip__icon']);
  });

  test('clicking a chip dispatches exactly one open intent', async ({ desktopPage }) => {
    await seed(desktopPage);

    await desktopPage.evaluate(() => {
      (window as never as { __opens: unknown[] }).__opens = [];
      window.addEventListener('waypoint:open-entity', (event) => {
        (window as never as { __opens: unknown[] }).__opens.push((event as CustomEvent).detail);
      });
    });

    await desktopPage.locator('[data-testid="mention-chip"]').first().click();

    const opens = await desktopPage.evaluate(
      () => (window as never as { __opens: unknown[] }).__opens
    );
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ action: 'open', path: 'sequences/vectors/pUC19.gb' });
  });

  test('an installation-backed primer uses the canonical icon and shared hover language', async ({
    desktopPage,
  }) => {
    await seed(desktopPage);

    const localOnly = desktopPage.locator('[data-testid="mention-chip"][data-local-only="true"]');
    await expect(localOnly).toHaveCount(1);
    await expect(localOnly).toContainText('hand-entered oligo');
    await expect(localOnly.locator('svg')).toHaveCount(1);
    await expect(localOnly).toHaveAttribute('aria-label', 'hand-entered oligo, Primer');
    await localOnly.hover();
    const detail = desktopPage.getByTestId('mention-chip-detail');
    await expect(detail).toHaveText('hand-entered oligo · Primer');
    await expect(detail).not.toContainText(/workspace|scope|database|unresolved/i);
  });

  test('hovering a chip does NOT reflow the sentence around it', async ({ desktopPage }) => {
    await seed(desktopPage);

    const chip = desktopPage.locator('[data-testid="mention-chip"]').first();
    await chip.waitFor();

    const before = await chip.evaluate((el) => {
      const paragraph = el.closest('p')!;
      return {
        chipWidth: Math.round(el.getBoundingClientRect().width),
        paragraphHeight: Math.round(paragraph.getBoundingClientRect().height),
        lastChildRight: Math.round(paragraph.getBoundingClientRect().right),
        paragraphText: paragraph.textContent ?? '',
      };
    });

    await chip.hover();
    await expect(desktopPage.locator('[data-testid="mention-chip-detail"]').first()).toBeVisible();

    const after = await chip.evaluate((el) => {
      const paragraph = el.closest('p')!;
      return {
        chipWidth: Math.round(el.getBoundingClientRect().width),
        paragraphHeight: Math.round(paragraph.getBoundingClientRect().height),
        lastChildRight: Math.round(paragraph.getBoundingClientRect().right),
        paragraphText: paragraph.textContent ?? '',
      };
    });

    expect(after.chipWidth, 'the chip must not grow on hover').toBe(before.chipWidth);
    expect(after.paragraphHeight, 'the paragraph must not reflow on hover').toBe(
      before.paragraphHeight
    );

    const position = await desktopPage
      .locator('[data-testid="mention-chip-detail"]')
      .first()
      .evaluate((el) => getComputedStyle(el).position);
    expect(position).toBe('fixed');
  });

  test('a chip reveals its extension-free name and entity type on hover', async ({
    desktopPage,
  }) => {
    await seed(desktopPage);

    const chip = desktopPage.locator('[data-testid="mention-chip"]').first();
    await expect(desktopPage.locator('[data-testid="mention-chip-detail"]')).toHaveCount(0);

    await chip.hover();
    const detail = desktopPage.locator('[data-testid="mention-chip-detail"]').first();
    await expect(detail).toHaveText('pUC19 · Sequence');
    await expect(detail).not.toContainText('.gb');
  });

  test('a chip is reachable and activatable by KEYBOARD', async ({ desktopPage }) => {
    await seed(desktopPage);

    await desktopPage.evaluate(() => {
      (window as never as { __opens: unknown[] }).__opens = [];
      window.addEventListener('waypoint:open-entity', (event) => {
        (window as never as { __opens: unknown[] }).__opens.push((event as CustomEvent).detail);
      });
    });

    const chip = desktopPage.locator('[data-testid="mention-chip"]').first();
    await chip.focus();
    await expect(desktopPage.locator('[data-testid="mention-chip-detail"]').first()).toBeVisible();

    await desktopPage.keyboard.press('Enter');
    const opens = await desktopPage.evaluate(
      () => (window as never as { __opens: unknown[] }).__opens
    );
    expect(opens).toHaveLength(1);
  });

  test('right-click and Shift+F10 expose the same focused action menu', async ({ desktopPage }) => {
    await seed(desktopPage);
    await desktopPage.evaluate(() => {
      (window as never as { __opens: unknown[] }).__opens = [];
      window.addEventListener('waypoint:open-entity', (event) => {
        (window as never as { __opens: unknown[] }).__opens.push((event as CustomEvent).detail);
      });
    });
    const chip = desktopPage.locator('[data-testid="mention-chip"]').first();

    await chip.click({ button: 'right' });
    await expect(desktopPage.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
    await desktopPage.keyboard.press('Escape');
    await expect(chip).toBeFocused();

    await desktopPage.keyboard.press('Shift+F10');
    const openItem = desktopPage.getByRole('menuitem', { name: 'Open' });
    const revealItem = desktopPage.getByRole('menuitem', { name: 'Show in Explorer' });
    await expect(openItem).toBeFocused();
    await desktopPage.keyboard.press('ArrowDown');
    await expect(revealItem).toBeFocused();
    await revealItem.click();

    const opens = await desktopPage.evaluate(
      () => (window as never as { __opens: Array<Record<string, unknown>> }).__opens
    );
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({
      action: 'reveal',
      path: 'sequences/vectors/pUC19.gb',
    });
  });
});

test('@evidence notebook reference chip renders inline, reveals its target, and opens once', async ({
  desktopPage,
}) => {
  await seed(desktopPage);

  const chip = desktopPage.locator('[data-testid="mention-chip"]').first();
  await chip.waitFor();

  expect(await chip.evaluate((el) => el.tagName.toLowerCase())).toBe('span');
  expect(await chip.evaluate((el) => Boolean(el.closest('p')))).toBe(true);
  await expect(desktopPage.locator('.ProseMirror p').first()).toContainText('Parts used:');

  await chip.hover();
  await expect(desktopPage.locator('[data-testid="mention-chip-detail"]').first()).toHaveText(
    'pUC19 · Sequence'
  );

  await expect(
    desktopPage.locator('[data-testid="mention-chip"][data-local-only="true"]')
  ).toHaveCount(1);

  await desktopPage.evaluate(() => {
    (window as never as { __opens: unknown[] }).__opens = [];
    window.addEventListener('waypoint:open-entity', (event) => {
      (window as never as { __opens: unknown[] }).__opens.push((event as CustomEvent).detail);
    });
  });
  await chip.click();
  const opens = await desktopPage.evaluate(
    () => (window as never as { __opens: unknown[] }).__opens
  );
  expect(opens).toHaveLength(1);
  expect(opens[0]).toMatchObject({ action: 'open', path: 'sequences/vectors/pUC19.gb' });
});
