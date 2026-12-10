// @electron-lane linux
import type { Locator } from '@playwright/test';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { expect, test } from './electron-fixtures';

const PRIMER_NAME = 'Regional assembly forward primer reviewed during final handoff';
const FINDINGS = [
  {
    title: 'Homology Tm is far from target',
    message: 'Junction 1 homology Tm is 10.0 C; target is near 50 C.',
  },
  {
    title: 'Homology GC content is outside preferred range',
    message: 'Junction 1 GC content is 10.0%.',
  },
  {
    title: 'Primer binding length is outside the preferred range',
    message: `${PRIMER_NAME} has a 36 bp binding site; preferred range is 18-35 bp.`,
  },
];

async function expectReadableText(text: Locator): Promise<void> {
  await text.scrollIntoViewIfNeeded();
  await expect(text).toBeInViewport({ ratio: 1 });
  const geometry = await text.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
      height: node.clientHeight,
      scrollHeight: node.scrollHeight,
      textOverflow: style.textOverflow,
      lineClamp: style.webkitLineClamp,
    };
  });
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
  expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.height + 1);
  expect(geometry.textOverflow).not.toBe('ellipsis');
  expect(geometry.lineClamp).toBe('none');
}

test('assembly warnings disclose every complete finding and keep keyboard focus plain', async ({
  page,
  electronApp,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(
      (candidate) => !candidate.isDestroyed() && candidate.webContents.getURL().length > 0
    );
    if (!window) throw new Error('The native desktop window is unavailable');
    window.setContentSize(960, 760);
  });
  await page.waitForFunction(() => window.innerWidth === 960);
  await page.waitForFunction(
    () =>
      typeof (window.__scenarios as { realAssemblyGibsonPcrPcr?: unknown } | undefined)
        ?.realAssemblyGibsonPcrPcr === 'function' &&
      typeof window.__scenarios?.applyScenarioDev === 'function',
    undefined,
    { timeout: 10_000 }
  );

  await page.evaluate(async (primerName) => {
    const scenarios = window.__scenarios as {
      realAssemblyGibsonPcrPcr: () => AppScenario;
      applyScenarioDev: (scenario: AppScenario) => void | Promise<void>;
    };
    const scenario = scenarios.realAssemblyGibsonPcrPcr();
    const design = Object.values(scenario.designs?.designs ?? {})[0];
    if (!design?.homologyRegions.length || !design.designPrimers.length)
      throw new Error('The maintained Gibson fixture is missing its drafted junctions');
    for (const homology of design.homologyRegions) {
      homology.encoding = { onLeft: 15, onRight: 15 };
      homology.metadata = { ...homology.metadata, tmEstimate: 50, gcContent: 50 };
    }
    for (const pair of design.designPrimers) {
      for (const primer of [pair.forward, pair.reverse]) {
        if (primer.direction === 'forward') primer.pbs.end = primer.pbs.start + 24;
        else primer.pbs.start = primer.pbs.end - 24;
      }
    }
    design.homologyRegions[0].metadata = {
      ...design.homologyRegions[0].metadata,
      tmEstimate: 10,
      gcContent: 10,
    };
    design.selectedJunctionIndex = design.homologyRegions[0].junctionIndex;
    const primer = design.designPrimers
      .map((pair) => pair.forward)
      .find((candidate) => candidate.junctionIndex === design.selectedJunctionIndex);
    if (!primer) throw new Error('The warning junction is missing its forward primer');
    primer.name = primerName;
    primer.pbs.end = primer.pbs.start + 36;
    scenario.dev = {
      scenarioId: 'e2e4555-complete-assembly-warning-text',
      initializeGit: true,
      materializeDesignArtifacts: true,
    };
    scenario.workspace = {
      folders: [{ path: '/workspace/real-fixtures', name: 'Assembly warning fixture' }],
    };
    window.__test?.setJunctionWorkbenchEnabled?.(true);
    window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    await scenarios.applyScenarioDev(scenario);
  }, PRIMER_NAME);

  const drawerToggle = page.getByTestId('assembly-drawer-toggle');
  await expect(drawerToggle).toBeVisible();
  if ((await drawerToggle.getAttribute('aria-pressed')) !== 'true') await drawerToggle.click();
  await expect(page.getByTestId('junction-workbench')).toBeVisible();
  const warnings = page.getByTestId('assembly-workbench-bottom-warning-summary');
  const summary = warnings.locator('summary');
  await expect(summary).toHaveText('3 warnings');
  await expect(warnings).not.toHaveAttribute('open');
  await expect(warnings.getByRole('list')).toBeHidden();
  await expectReadableText(summary);
  const collapsedHeight = await warnings.evaluate((node) => node.clientHeight);
  expect(collapsedHeight).toBeLessThanOrEqual(44);
  await testInfo.attach('assembly-warnings-collapsed', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await summary.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  const focus = await summary.evaluate((node) => {
    const style = getComputedStyle(node);
    const transparentOutline =
      style.outlineColor === 'transparent' ||
      /^(?:rgba|hsla)\([^)]*,\s*0(?:\.0+)?\)$/.test(style.outlineColor) ||
      /\/\s*0(?:\.0+)?\)$/.test(style.outlineColor);
    return {
      keyboardFocus: node.matches(':focus-visible'),
      shadow: style.boxShadow,
      visibleOutline:
        style.outlineStyle !== 'none' &&
        Number.parseFloat(style.outlineWidth) > 0 &&
        !transparentOutline,
      underline: style.textDecorationLine,
      bottomBorder: style.borderBottomWidth,
    };
  });
  expect(focus).toEqual({
    keyboardFocus: true,
    shadow: 'none',
    visibleOutline: true,
    underline: 'none',
    bottomBorder: '0px',
  });
  await page.keyboard.press('Enter');
  await expect(warnings).toHaveAttribute('open', '');
  const items = warnings.getByRole('listitem');
  await expect(items).toHaveCount(FINDINGS.length);
  for (const [index, finding] of FINDINGS.entries()) {
    const item = items.nth(index);
    await expect(item.getByText(finding.title, { exact: true })).toBeVisible();
    const message = item.getByText(finding.message, { exact: true });
    await expect(message).toBeVisible();
    await expectReadableText(message);
    await expectReadableText(item.getByText(finding.title, { exact: true }));
  }
  expect(
    await warnings
      .getByRole('list')
      .evaluate((node) => getComputedStyle(node.parentElement!).borderTopWidth)
  ).toBe('0px');
  await expect(warnings.locator('hr')).toHaveCount(0);
  await testInfo.attach('assembly-warnings-open', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await summary.focus();
  await page.keyboard.press('Space');
  await expect(warnings).not.toHaveAttribute('open');
  await expect(warnings.getByRole('list')).toBeHidden();
  await summary.click();
  await expect(warnings).toHaveAttribute('open', '');
  await expect(items).toHaveCount(3);
  expect(pageErrors).toEqual([]);
});
