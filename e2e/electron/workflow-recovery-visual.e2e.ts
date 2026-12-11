// @electron-lane manual: isolated native visual fixtures; no account or publication qualification
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { isScenarioPresetReady } from '../helpers/desktop-test-window';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';

const visualInputs = (() => {
  const packet = process.env.DNAFORGE_VISUAL_PACKET;
  const sourceFile = process.env.DNAFORGE_VISUAL_SOURCE;
  const phase = process.env.DNAFORGE_VISUAL_PHASE;
  if (!packet && !sourceFile && !phase) return null;
  if (!packet || !sourceFile || (phase !== 'before' && phase !== 'after'))
    throw new Error(
      'Visual capture needs its actual packet, source binding and before/after phase'
    );
  const source: Record<string, unknown> = JSON.parse(readFileSync(sourceFile, 'utf8'));
  const review: { id: string } = JSON.parse(
    readFileSync(join(packet, 'visual-review-packet.json'), 'utf8')
  );
  return { packet, phase, source, review };
})();
test.skip(visualInputs === null, 'Manual visual capture inputs were not supplied');
function captureInputs() {
  if (!visualInputs) throw new Error('Manual visual capture is not configured');
  return visualInputs;
}
const bases = 'ACGTACGTACGAATTCTGCACTGCACTGCA';
test.use({ sidecarOwnership: 'electron' });
test.beforeEach(async ({ page, electronApp }) => {
  const { source } = captureInputs();
  expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(source.rendererPath);
  const runtime = await electronApp.evaluate(({ app }) => ({
    appPath: app.getAppPath(),
    executable: process.execPath,
  }));
  await test.info().attach('actual-native-visual-runtime', {
    body: Buffer.from(JSON.stringify(runtime)),
    contentType: 'application/json',
  });
});

async function theme(page: Page, value: 'light' | 'dark') {
  const current = page.getByRole('button', { name: `Switch to ${value} mode`, exact: true });
  if (await current.isVisible()) await current.click();
  await expect(
    page.getByRole('button', {
      name: `Switch to ${value === 'dark' ? 'light' : 'dark'} mode`,
      exact: true,
    })
  ).toBeVisible();
}

async function readableFragmentDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Add RD Fragment to Assembly?', exact: true });
  const appearance = await dialog.evaluate((element) => {
    const style = getComputedStyle(element);
    const parse = (value: string) => {
      const parts = value
        .match(/^rgba?\(([^)]+)\)$/)?.[1]
        ?.split(',')
        .map(Number);
      if (!parts || parts.length < 3 || parts.some((value) => !Number.isFinite(value)))
        throw new Error('Native dialog did not expose an RGB color');
      return { red: parts[0], green: parts[1], blue: parts[2], alpha: parts[3] ?? 1 };
    };
    const background = parse(style.backgroundColor);
    const foreground = parse(style.color);
    const luminance = (color: typeof background) => {
      const channel = (value: number) => {
        const normalized = value / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return (
        0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)
      );
    };
    const contrast = (first: typeof background, second: typeof background) => {
      const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
      return (values[0] + 0.05) / (values[1] + 0.05);
    };
    const labels = Array.from(
      element.querySelectorAll<HTMLElement>('.text-center, [class*="text-blue-"], .text-fg-muted')
    ).map((label) => {
      const layers = [];
      for (let current: HTMLElement | null = label; current; current = current.parentElement) {
        const layer = parse(getComputedStyle(current).backgroundColor);
        layers.push(layer);
        if (layer.alpha === 1) break;
      }
      const effectiveBackground = layers.reverse().reduce(
        (base, layer) => ({
          red: layer.red * layer.alpha + base.red * (1 - layer.alpha),
          green: layer.green * layer.alpha + base.green * (1 - layer.alpha),
          blue: layer.blue * layer.alpha + base.blue * (1 - layer.alpha),
          alpha: layer.alpha + base.alpha * (1 - layer.alpha),
        }),
        { red: 0, green: 0, blue: 0, alpha: 0 }
      );
      const color = getComputedStyle(label).color;
      return {
        text: label.textContent?.trim(),
        foreground: color,
        effectiveBackground,
        textContrast: contrast(effectiveBackground, parse(color)),
      };
    });
    return {
      background: style.backgroundColor,
      foreground: style.color,
      backgroundAlpha: background.alpha,
      textContrast: contrast(background, foreground),
      labels,
    };
  });
  await test.info().attach('native-fragment-dialog-readability', {
    body: Buffer.from(JSON.stringify(appearance)),
    contentType: 'application/json',
  });
  expect(
    appearance.backgroundAlpha,
    'fragment confirmation must hide scientific content behind it'
  ).toBe(1);
  expect(
    appearance.textContrast,
    'fragment confirmation text must remain readable on its opaque surface'
  ).toBeGreaterThanOrEqual(4.5);
  for (const label of appearance.labels)
    expect(label.textContrast, `fragment confirmation label: ${label.text}`).toBeGreaterThanOrEqual(
      4.5
    );
}

async function capture(page: Page, change: string, state: string, note: string) {
  const { packet, phase, source, review } = captureInputs();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
          .filter((node) => node.getBoundingClientRect().width > 0)
          .every((node) => {
            for (let current: HTMLElement | null = node; current; current = current.parentElement)
              if (Number(getComputedStyle(current).opacity) < 0.999) return false;
            return node.getAnimations({ subtree: true }).every((animation) => {
              const timing = animation.effect?.getComputedTiming();
              return timing?.iterations === Infinity || animation.playState !== 'running';
            });
          })
      )
    )
    .toBe(true);
  const context = await page.evaluate(
    (visibleState) => ({
      runtime: 'electron',
      theme: document.querySelector(
        'button[aria-label="Switch to light mode"], button[title="Switch to light mode"]'
      )
        ? 'dark'
        : 'light',
      state: visibleState,
      viewport: { width: innerWidth, height: innerHeight },
      devicePixelRatio,
    }),
    state
  );
  const appearance = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[role="dialog"], [role="dialog"] section')
    ).map((node) => ({
      tag: node.tagName,
      opacity: getComputedStyle(node).opacity,
      backgroundColor: getComputedStyle(node).backgroundColor,
      color: getComputedStyle(node).color,
    }))
  );
  await test.info().attach(`${change}-settled-appearance`, {
    body: Buffer.from(JSON.stringify(appearance)),
    contentType: 'application/json',
  });
  const directory = join(packet, 'visual-capture-inputs');
  mkdirSync(directory, { recursive: true });
  const id = randomUUID();
  const image = join(directory, `${change}-${phase}-${id}.png`);
  writeFileSync(image, await page.screenshot({ type: 'png', animations: 'disabled' }), {
    flag: 'wx',
  });
  writeFileSync(
    join(directory, `${change}-${phase}-${id}.json`),
    JSON.stringify({ reviewId: review.id, change, phase, image, source, context, note }, null, 2) +
      '\n',
    { flag: 'wx' }
  );
}

async function assembly(page: Page) {
  await page.waitForFunction(isScenarioPresetReady);
  await page.evaluate(async () => {
    const apply = window.__scenarios?.applyDevScenarioPreset;
    if (!apply) throw new Error('Native scenario factory is unavailable');
    await apply('real-assembly-gibson-pcr-pcr');
  });
  const toggle = page.getByTestId('assembly-drawer-toggle');
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(
    page
      .getByTestId('assembly-panel-scroll')
      .getByRole('button', { name: 'Export CSV', exact: true })
  ).toBeEnabled();
}

async function visualSequence(page: Page): Promise<string> {
  const root = await page.evaluate(async (content) => {
    const project = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Visual digest project',
    });
    const imported = await window.electronAPI.workspace.importSequenceFromContent({
      targetRoot: project.rootPath,
      relativePath: 'Visual fragment.gb',
      content,
      collisionPolicy: 'refuse',
    });
    if (imported.kind !== 'imported') throw new Error('Native visual import refused');
    await window.__test.mountFolderInPlace(project.rootPath);
    await window.__test.waitForWorkspaceReconcileIdle(project.rootPath);
    return project.rootPath;
  }, `LOCUS       Visual_fragment 30 bp DNA linear SYN 01-JAN-2026\nDEFINITION  Synthetic visual fixture\nFEATURES             Location/Qualifiers\n     misc_feature    1..4\n                     /label="Visual feature"\nORIGIN\n        1 ${bases}\n//\n`);
  await fileTreeItemByName(page, 'Visual fragment').dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  return root;
}

test('visual native drop and settled confirmation states', async ({ page }) => {
  const { phase } = captureInputs();
  test.setTimeout(180_000);
  const restore = await preserveDigestClipboard([bases.slice(0, 11)]);
  try {
    await page.setViewportSize({ width: 1200, height: 800 });
    await theme(page, 'light');
    const root = await visualSequence(page);
    const picker = await openRootAddPicker(page, root);
    await picker.getByRole('menuitem', { name: 'Assembly', exact: true }).click();
    await page
      .getByRole('menu', { name: 'Assembly actions' })
      .getByRole('menuitem', { name: 'Blank assembly', exact: true })
      .click();
    const tab = page.locator('[role="tab"][data-tab-label="Untitled Assembly"]');
    await tab.click({ button: 'right' });
    await page.getByTestId('tab-context-menu').getByText('Split Right', { exact: true }).click();
    const origin = page
      .locator('[data-panel-content]')
      .filter({ has: page.getByTestId('sequence-loaded') });
    await origin.getByTestId('toolbar-restriction-enzymes').click();
    const drawer = origin.getByTestId('restriction-enzymes-drawer');
    await drawer.getByPlaceholder('Name').fill('EcoRI');
    await drawer.getByText('EcoRI', { exact: false }).first().click();
    await origin.getByRole('button', { name: 'Virtual Digest', exact: true }).click();
    const row = origin
      .locator('[draggable="true"]')
      .filter({ has: page.getByText('Fragment 1', { exact: true }) });
    await expect(row).toContainText('11 bp');
    await row.getByTitle('Copy fragment sequence to clipboard').click();
    await restore.claimSyntheticText(bases.slice(0, 11));
    const cue = page.getByTestId('assembly-empty-parts-cue');
    const dialog = page.getByRole('dialog', { name: 'Add RD Fragment to Assembly?', exact: true });
    await row.dragTo(cue);
    if (await dialog.isVisible())
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await row.dragTo(cue);
    await expect(dialog).toBeVisible();
    if (phase === 'after') await readableFragmentDialog(page);
    await capture(
      page,
      'fragment-confirmation-light',
      'Current fragment confirmation after two deliberate real drag attempts',
      `${phase}: same actual native confirmation; two physical drags expose it in both versions. First-attempt behavior is captured separately. Settled opacity and colors are recorded.`
    );
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    for (const variant of [
      { id: 'assembly-drop-light', theme: 'light', width: 1200 },
      { id: 'assembly-drop-dark', theme: 'dark', width: 1200 },
      { id: 'assembly-drop-narrow', theme: 'light', width: 960 },
    ] as const) {
      await page.setViewportSize({ width: variant.width, height: 800 });
      await theme(page, variant.theme);
      const drawerToggle = page.getByTestId('assembly-drawer-toggle');
      await drawerToggle.click();
      await expect(cue).toHaveCount(0);
      await drawerToggle.click();
      await expect(cue).toBeVisible();
      await page.mouse.move(20, 20);
      await row.dragTo(cue);
      if (phase === 'after') {
        await expect(dialog).toBeVisible();
        await readableFragmentDialog(page);
      } else await expect(cue).toBeVisible();
      await capture(
        page,
        variant.id,
        'After the real current fragment drag into the empty assembly',
        `${phase}: actual native ${variant.theme} UI at width ${variant.width}; real drag, current synthetic fragment, settled visible state.`
      );
      if (await dialog.isVisible())
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  } finally {
    await restore();
  }
});

test('visual native CSV recovery states', async ({ page, electronApp }, info) => {
  const { phase } = captureInputs();
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1200, height: 800 });
  await theme(page, 'light');
  await assembly(page);
  await electronApp.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, info.outputDir);
  const owner = await electronApp.browserWindow(page);
  try {
    await owner.evaluate(
      (window, output) => {
        window.webContents.session.on('will-download', (_event, item) => item.setSavePath(output));
      },
      join(info.outputDir, 'visual-download.csv')
    );
  } finally {
    await owner.dispose();
  }
  const csv = page
    .getByTestId('assembly-panel-scroll')
    .getByRole('button', { name: 'Export CSV', exact: true });
  await csv.click();
  if (phase === 'after')
    await expect(page.getByRole('status').filter({ hasText: 'Download requested.' })).toBeVisible();
  else await expect(csv).toBeEnabled();
  await capture(
    page,
    'csv-export-recovery',
    'After native CSV write refusal and browser download request',
    `${phase}: actual native EISDIR refusal from the owned output directory; capture the browser-fallback message state.`
  );
  await page.evaluate(() => {
    URL.createObjectURL = () => {
      throw new Error('Synthetic visual browser download refusal');
    };
  });
  await csv.click();
  if (phase === 'after')
    await expect(page.getByRole('alert').filter({ hasText: 'Could not download' })).toBeVisible();
  else await expect(csv).toBeEnabled();
  await capture(
    page,
    'csv-browser-refusal',
    'After native CSV write refusal and browser download refusal',
    `${phase}: native write refusal and isolated renderer URL refusal; visual recovery state only.`
  );
});

async function isolatedShareReplies(app: ElectronApplication) {
  await app.evaluate(({ ipcMain, clipboard }) => {
    clipboard.writeText = () => {
      throw new Error('Synthetic visual clipboard refusal');
    };
    for (const channel of [
      'cloudSync:copyShareLink',
      'deepShare:preflight',
      'deepShare:publish',
      'deepShare:cancel',
      'cloudSync:setEnabled',
    ])
      ipcMain.removeHandler(channel);
    ipcMain.handle('cloudSync:setEnabled', () => {
      throw new Error('Visual fixture does not enable cloud sync');
    });
    ipcMain.handle('cloudSync:copyShareLink', () => ({
      ok: true,
      url: 'https://dnaforge.invalid/d/visual#synthetic',
      versionId: 'visual-version',
      versionNumber: 3,
    }));
    ipcMain.handle('deepShare:cancel', () => ({ ok: true }));
    ipcMain.handle('deepShare:preflight', (_event, request: unknown) => {
      if (
        !request ||
        typeof request !== 'object' ||
        !('rootArtifactId' in request) ||
        typeof request.rootArtifactId !== 'string' ||
        !('workspaceUuid' in request) ||
        typeof request.workspaceUuid !== 'string'
      )
        throw new Error('Visual preflight request has no exact target');
      const artifact = { id: request.rootArtifactId, type: 'design', name: 'Visual assembly' };
      return {
        ok: true,
        review: {
          workspace: {
            uuid: request.workspaceUuid,
            name: 'Visual project',
            remoteWorkspaceId: 'visual-remote',
          },
          rootArtifactId: artifact.id,
          rootArtifact: artifact,
          manifest: {
            rootArtifactId: artifact.id,
            artifacts: [artifact],
            relationships: [],
            files: [],
            chats: [],
            omissions: [],
          },
          files: [],
          chats: [],
          conversationCandidates: [],
          digest: 'a'.repeat(64),
        },
      };
    });
    ipcMain.handle('deepShare:publish', () => ({
      ok: true,
      url: 'https://dnaforge.invalid/d/visual#synthetic',
      shortId: 'visual',
      shareId: 'visual-share',
      versionId: 'visual-version',
      versionNumber: 3,
      versionContentSha256: 'a'.repeat(64),
      bundleId: 'visual-bundle',
      bundleContentSha256: 'b'.repeat(64),
    }));
  });
}

async function syntheticSignedInRenderer(page: Page) {
  await page.evaluate(() =>
    window.__test.setAuthState({
      status: 'signed-in',
      session: {
        accountId: '33850000-0000-4000-8000-000000000002',
        email: 'visual@example.invalid',
        displayName: 'Visual fixture',
      },
    })
  );
}

test('visual snapshot copy recovery from isolated synthetic replies', async ({
  page,
  electronApp,
}) => {
  const { phase } = captureInputs();
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1200, height: 800 });
  await theme(page, 'light');
  await isolatedShareReplies(electronApp);
  const root = await page.evaluate(async () => {
    const project = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Visual project',
    });
    await window.__test.mountFolderInPlace(project.rootPath);
    await window.__test.waitForWorkspaceReconcileIdle(project.rootPath);
    return project.rootPath;
  });
  await syntheticSignedInRenderer(page);
  await page
    .locator(`[data-testid="project-root-menu-button"][data-project-path=${JSON.stringify(root)}]`)
    .click();
  await page.getByRole('menuitem', { name: /project history/i }).click();
  await expect(page.getByTestId('project-home')).toBeVisible();
  const share = page.getByTestId('share-snapshot-button');
  await expect(share).toBeEnabled();
  await share.click();
  await page.getByRole('button', { name: 'Back up & copy link', exact: true }).click();
  if (phase === 'after')
    await expect(
      page.getByRole('button', { name: 'Copy snapshot link', exact: true })
    ).toBeVisible();
  else
    await expect(
      page.getByText('Synthetic visual clipboard refusal', { exact: false })
    ).toBeVisible();
  await capture(
    page,
    'snapshot-copy-recovery',
    'After isolated synthetic publication reply and clipboard refusal',
    `${phase}: actual native UI with fake renderer identity and local IPC replies. No account sign-in, cloud enablement or publication occurs; this qualifies appearance only.`
  );
});

test('visual Deep Share copy recovery from isolated synthetic replies', async ({
  page,
  electronApp,
}) => {
  const { phase } = captureInputs();
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1200, height: 800 });
  await theme(page, 'light');
  await isolatedShareReplies(electronApp);
  await visualSequence(page);
  await syntheticSignedInRenderer(page);
  const share = page.getByTestId('deep-share-button');
  await expect(share).toBeEnabled();
  await share.click();
  const dialog = page.getByTestId('deep-share-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('deep-share-publish').click();
  if (phase === 'after')
    await expect(
      dialog.getByRole('button', { name: 'Copy published link', exact: true })
    ).toBeVisible();
  else
    await expect(
      dialog.getByText('Synthetic visual clipboard refusal', { exact: false })
    ).toBeVisible();
  await capture(
    page,
    'deep-share-copy-recovery',
    'After isolated synthetic Deep Share reply and clipboard refusal',
    `${phase}: actual native UI with fake renderer identity and local IPC replies. No account sign-in, provider, cloud enablement or publication occurs; appearance only.`
  );
});
