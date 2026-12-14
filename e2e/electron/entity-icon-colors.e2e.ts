// @electron-lane linux

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Locator, Page } from '@playwright/test';
import { buildSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import {
  test as base,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
  selectSettingsSection,
} from './electron-fixtures';
import { createTestWorkspace, materializeFixtureFile } from './fixtures/git-workspace';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';
import { waitForAgentCallerReady } from './helpers/agent-caller-ready';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { expandLimsRegistry, openLimsRegistry } from './lims-shared';

const palette = {
  light: {
    dna: '#298054',
    rna: '#8055af',
    protein: '#bc4d51',
    data: '#3479b5',
    code: '#a46a25',
    neutral: '#77786f',
  },
  dark: {
    dna: '#80c79c',
    rna: '#c2a0e7',
    protein: '#f29798',
    data: '#8ab8ec',
    code: '#e2b270',
    neutral: '#a4aa9b',
  },
} as const;
type Family = keyof typeof palette.light;
type Theme = keyof typeof palette;
type NativeToolOutput = {
  name: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
};

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'e2e5320-icon-colors' });
    const root = join(workspace.dir, 'Managed DNA');
    mkdirSync(join(root, '.forge'), { recursive: true });
    writeFileSync(join(root, 'Managed DNA.gb'), readFileSync(workspace.gbFile));
    writeFileSync(
      join(root, '.forge', 'plasmid.json'),
      JSON.stringify(
        buildSequencePackageDocument({
          id: randomUUID(),
          name: 'Managed DNA',
          product: { file: 'Managed DNA.gb', topology: 'circular' },
        })
      )
    );
    writeFileSync(join(workspace.dir, 'Guide.frn'), '>Guide RNA\nACGUACGUACGUACGUACGU\n');
    writeFileSync(join(workspace.dir, 'Protein.faa'), '>Protein\nMPEPTIDE\n');
    writeFileSync(join(workspace.dir, 'Samples.csv'), 'sample,value\nA,1\nB,2\n');
    writeFileSync(join(workspace.dir, 'Analysis.py'), 'print("analysis")\n');
    writeFileSync(join(workspace.dir, 'Settings.json'), '{"analysis":true}\n');
    writeFileSync(join(workspace.dir, 'Notes.txt'), 'Observations\n');
    materializeFixtureFile('sampleImagePng', join(workspace.dir, 'Figure.png'));
    workspace.git('add .');
    workspace.git('commit -m "Add icon color fixtures"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});
test.use({ sidecarOwnership: 'electron' });

function rgb(hex: string) {
  return `rgb(${[1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`;
}

async function capture(page: Page, name: string, state: unknown) {
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  await test.info().attach(`${name}-state`, {
    body: JSON.stringify(state, null, 2),
    contentType: 'application/json',
  });
}

test('file and entity icons keep one type palette across workspace surfaces and themes', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  const mismatches: string[] = [];
  const observations: Array<Record<string, unknown>> = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await waitForAgentCallerReady(page);
  const client = new Client({ name: 'e2e5320-icon-color-proof', version: '1.0.0' });
  await client.connect(
    await createElectronMcpStdioTransport(page, { sessionAuthority: 'snapshot' })
  );
  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.structuredContent, JSON.stringify(response)).toMatchObject({ ok: true });
    return (response.structuredContent as { result: T }).result;
  }
  let rna: { primerId: string };
  let protein: { proteinId: string; artifactPath: string };
  try {
    rna = await call('create_primer', {
      name: 'RNA oligo',
      artifactPath: 'RNA oligo.primer.json',
      oligo: {
        vendor: 'idt',
        orderType: 'rna',
        notation: 'rArCrGrUrArCrGrUrArCrGrUrArCrGrUrArCrGrU',
      },
    });
    protein = await call('create_protein', {
      name: 'Native protein',
      sequence: 'MPEPTIDE',
      destinationPath: '.',
    });
  } finally {
    await client.close();
  }
  const records = await page.evaluate(async (rootPath) => {
    const owners = await window.electronAPI.db.select<Array<{ id: number }>>(
      'SELECT id FROM workspaces WHERE path=?',
      [rootPath]
    );
    if (!owners[0]) throw new Error('The native project identity is missing.');
    const analysisPath = `${rootPath}/Analysis.py`;
    const analysisBefore = await window.electronAPI.db.select<Array<{ id: string }>>(
      "SELECT e.id FROM catalog_entities e JOIN catalog_entity_files f ON f.entity_id=e.id WHERE f.path=? AND f.status='current' AND e.status='active'",
      [analysisPath]
    );
    const analysis = await window.electronAPI.db.registerWorkspaceFile({
      path: analysisPath,
      name: 'Analysis.py',
      entityType: 'file',
      fileKind: 'text',
      workspaceRoot: rootPath,
    });
    const rna = await window.electronAPI.lims.registerEntity({
      kind: 'rna_oligo',
      name: 'Registry RNA',
      workspaceId: owners[0].id,
      fields: { sequence: { mode: 'inline', bases: 'ACGUACGU', length: 8, topology: 'linear' } },
    });
    const strain = await window.electronAPI.lims.registerEntity({
      kind: 'strain',
      name: 'Registry strain',
      workspaceId: owners[0].id,
      fields: { genotypeCanonical: 'recA1' },
    });
    return {
      rna: rna.id,
      strain: strain.id,
      analysis: { id: analysis.id, name: analysis.name, type: analysis.type },
      analysisBefore,
    };
  }, workspace.dir);
  const dnaEntityId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  const dnaPath = sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile);
  const notebook = await page.evaluate(
    async ({ rootPath, dnaEntityId, dnaPath, rnaId, proteinId, strainId }) => {
      const created = await window.electronAPI.notebook.create({
        title: 'Icon references',
        workspaceRoot: rootPath,
        requestId: 'e2e5320-notebook',
      });
      if (created.status !== 'created') throw new Error(JSON.stringify(created));
      const references = [
        { entityType: 'sequence', label: 'DNA reference', entityId: dnaEntityId, path: dnaPath },
        {
          entityType: 'registry',
          registryKind: 'rna_oligo',
          label: 'RNA reference',
          entityId: rnaId,
        },
        { entityType: 'protein', label: 'Protein reference', entityId: proteinId },
        {
          entityType: 'registry',
          registryKind: 'strain',
          label: 'Strain reference',
          entityId: strainId,
        },
      ];
      const edited = await window.electronAPI.notebook.execute({
        documentId: created.snapshot.documentId,
        expectedRevision: created.snapshot.revision,
        operation: {
          kind: 'splice-blocks',
          index: 0,
          deleteCount: 1,
          blocks: references.map((attrs) => ({
            type: 'paragraph',
            content: [{ type: 'mention', attrs }],
          })),
        },
      });
      return window.electronAPI.notebook.execute({
        documentId: edited.documentId,
        expectedRevision: edited.revision,
        operation: { kind: 'save' },
      });
    },
    {
      rootPath: workspace.dir,
      dnaEntityId,
      dnaPath,
      rnaId: records.rna,
      proteinId: protein.proteinId,
      strainId: records.strain,
    }
  );
  await test.info().attach('native-fixture-identities', {
    body: JSON.stringify({ rna, protein, records, notebook }),
    contentType: 'application/json',
  });

  async function observe(
    theme: Theme,
    surface: string,
    name: string,
    family: Family,
    icon: Locator
  ) {
    await expect(icon).toBeVisible();
    const computed = await icon.evaluate((node) => {
      const style = getComputedStyle(node);
      return { color: style.color, opacity: style.opacity, stroke: style.stroke, fill: style.fill };
    });
    observations.push({
      theme,
      surface,
      name,
      family,
      expected: rgb(palette[theme][family]),
      ...computed,
    });
    if (computed.color !== rgb(palette[theme][family]))
      mismatches.push(
        `${theme} ${surface} ${name}: ${computed.color}, expected ${rgb(palette[theme][family])}`
      );
  }
  async function observeToolRow(
    theme: Theme,
    surface: string,
    name: string,
    family: Family,
    row: Locator
  ) {
    const icon = row.locator('svg').first();
    if ((await icon.count()) > 0) {
      await observe(theme, surface, name, family, icon);
      return;
    }
    const legacy = await row.evaluate((node, label) => {
      const slot = node.firstElementChild;
      const text = slot?.textContent?.trim() ?? '';
      const missing = !slot || !text || text === label;
      return {
        representation: missing ? 'missing-icon' : 'text-glyph',
        glyph: missing ? null : text,
        iconSlotTag: slot?.tagName ?? null,
      };
    }, name);
    observations.push({
      theme,
      surface,
      name,
      family,
      expected: rgb(palette[theme][family]),
      color: null,
      ...legacy,
    });
    mismatches.push(
      `${theme} ${surface} ${name}: ${legacy.representation}${legacy.glyph ? ` ${legacy.glyph}` : ''}, expected an SVG colored ${rgb(palette[theme][family])}`
    );
  }
  const fileCases: Array<[string, Family]> = [
    [basename(workspace.gbFile), 'dna'],
    ['Managed DNA', 'dna'],
    ['Guide.frn', 'rna'],
    ['Protein.faa', 'protein'],
    ['Samples.csv', 'data'],
    ['Analysis.py', 'code'],
    ['Settings.json', 'code'],
    ['Figure.png', 'neutral'],
    ['Notes.txt', 'neutral'],
    ['RNA oligo.primer.json', 'rna'],
    [basename(protein.artifactPath), 'protein'],
  ];
  const toolConversationId = randomUUID();
  const toolConversationTitle = 'Native icon color results';
  let toolHistorySeeded = false;
  for (const theme of ['light', 'dark'] as const) {
    await selectSettingsSection(page, 'appearance');
    await page.getByTestId(`theme-toggle-${theme}`).click();
    await expect
      .poll(() => page.locator('html').evaluate((node) => node.classList.contains('dark')))
      .toBe(theme === 'dark');
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    for (const [name, family] of fileCases)
      await observe(
        theme,
        'files',
        name,
        family,
        fileTreeItemByName(page, name).locator('svg').first()
      );
    await capture(
      page,
      `files-${theme}`,
      observations.filter((entry) => entry.theme === theme)
    );
    const openedTabIds = new Map<string, string>();
    for (const [name, family] of [
      ['Managed DNA', 'dna'],
      ['Samples.csv', 'data'],
      ['Analysis.py', 'code'],
      ['Figure.png', 'neutral'],
      [basename(protein.artifactPath), 'protein'],
      ['RNA oligo.primer.json', 'rna'],
    ] as Array<[string, Family]>) {
      await fileTreeItemByName(page, name).dblclick();
      const tabLabel =
        name === basename(protein.artifactPath)
          ? 'Native protein'
          : name === 'RNA oligo.primer.json'
            ? 'RNA oligo'
            : name;
      const tab = page.locator(`[role="tab"][data-tab-label="${tabLabel}"]`);
      await expect(tab).toHaveCount(1);
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const tabId = await tab.getAttribute('data-tab-id');
      if (!tabId) throw new Error(`The opened ${name} tab has no stable identity.`);
      openedTabIds.set(name, tabId);
      const stableTab = page.getByTestId(`tab-${tabId}`);
      await observe(theme, 'active-tab', name, family, stableTab.locator('.tab-icon'));
      await fileTreeItemByName(page, 'Icon references').dblclick();
      await expect(page.locator('[role="tab"][data-tab-label="Icon references"]')).toHaveAttribute(
        'aria-selected',
        'true'
      );
      await expect(stableTab).toHaveAttribute('aria-selected', 'false');
      await observe(theme, 'inactive-tab', name, family, stableTab.locator('.tab-icon'));
      await stableTab.hover();
      await observe(theme, 'hovered-tab', name, family, stableTab.locator('.tab-icon'));
    }
    await page.mouse.move(0, 0);
    await capture(
      page,
      `tabs-and-references-${theme}`,
      observations.filter((entry) => entry.theme === theme)
    );
    const chips = page
      .locator('.ProseMirror[contenteditable="true"]:visible')
      .getByTestId('mention-chip');
    await expect(chips).toHaveCount(4);
    for (const [index, family] of ['dna', 'rna', 'protein', 'neutral'].entries())
      await observe(
        theme,
        'notebook-reference',
        String(index),
        family as Family,
        chips.nth(index).locator('svg').first()
      );
    await capture(
      page,
      `notebook-references-${theme}`,
      observations.filter(
        (entry) => entry.theme === theme && entry.surface === 'notebook-reference'
      )
    );
    const editor = page.locator('.ProseMirror[contenteditable="true"]:visible');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    for (const [query, label, family] of [
      ['Analysis', records.analysis.name, 'code'],
      ['RNA oligo', 'RNA oligo', 'rna'],
      ['Native protein', 'Native protein', 'protein'],
    ] as Array<[string, string, Family]>) {
      await page.keyboard.type(`@${query}`);
      const mentionMenu = page.getByTestId('mention-menu');
      await expect(editor.locator('.wp-inline-query')).toHaveText(`@${query}`);
      const result = mentionMenu.getByTestId('mention-menu-item').filter({
        has: page.getByText(label, { exact: true }),
      });
      await expect(result).toHaveCount(1);
      await observe(theme, 'notebook-mention-picker', label, family, result.locator('svg').first());
      await capture(
        page,
        `notebook-mention-${family}-${theme}`,
        observations.filter(
          (entry) => entry.theme === theme && entry.surface === 'notebook-mention-picker'
        )
      );
      await page.keyboard.press('Escape');
      for (let index = 0; index <= query.length; index += 1) await page.keyboard.press('Backspace');
    }
    await page.getByTestId('home-button').click();
    const home = page.getByTestId('home-panel');
    await expect(home).toBeVisible();
    const recentList = home.getByTestId('home-recently-edited-list');
    for (const [name, label, family] of [
      ['Managed DNA', 'Managed DNA', 'dna'],
      [basename(protein.artifactPath), 'Native protein', 'protein'],
      ['RNA oligo.primer.json', 'RNA oligo', 'rna'],
    ] as Array<[string, string, Family]>) {
      const recent = recentList.getByRole('button').filter({
        has: page.getByText(label, { exact: true }),
      });
      await expect(recent).toHaveCount(1);
      const recentId = await recent.getAttribute('data-testid');
      if (!recentId) throw new Error(`The recent ${label} row has no stable identity.`);
      const recentRow = home.getByTestId(recentId);
      await recentRow.scrollIntoViewIfNeeded();
      await observe(theme, 'home-recently-edited', label, family, recentRow.locator('svg').first());
      const tabId = openedTabIds.get(name);
      if (!tabId) throw new Error(`The Home ${label} row has no opened tab identity.`);
      const openTabRow = home.getByTestId(`home-open-tab-${tabId}`);
      await openTabRow.scrollIntoViewIfNeeded();
      await observe(theme, 'home-open-tabs', label, family, openTabRow.locator('svg').first());
      if (family === 'dna')
        await capture(
          page,
          `home-managed-dna-${theme}`,
          observations.filter(
            (entry) => entry.theme === theme && String(entry.surface).startsWith('home-')
          )
        );
    }
    await capture(
      page,
      `home-rna-and-protein-${theme}`,
      observations.filter(
        (entry) => entry.theme === theme && String(entry.surface).startsWith('home-')
      )
    );
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    const picker = await openRootAddPicker(page, workspace.dir);
    for (const [name, family] of [
      ['Notebook Entry', 'neutral'],
      ['Assembly', 'dna'],
      ['DNA sequences', 'dna'],
      ['DNA oligos', 'dna'],
      ['RNA oligos', 'rna'],
      ['Strains', 'neutral'],
      ['Proteins', 'protein'],
    ] as Array<[string, Family]>)
      await observe(
        theme,
        'add-picker',
        name,
        family,
        picker.getByRole('menuitem', { name, exact: true }).locator('svg').first()
      );
    await capture(
      page,
      `add-picker-${theme}`,
      observations.filter((entry) => entry.theme === theme && entry.surface === 'add-picker')
    );
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.getByTestId('lims-registry-search').fill('Registry');
    await observe(
      theme,
      'registry',
      'RNA',
      'rna',
      page.getByTestId(`lims-registry-row-${records.rna}`).locator('svg').first()
    );
    await observe(
      theme,
      'registry',
      'strain',
      'neutral',
      page.getByTestId(`lims-registry-row-${records.strain}`).locator('svg').first()
    );
    await capture(
      page,
      `registry-${theme}`,
      observations.filter((entry) => entry.theme === theme && entry.surface === 'registry')
    );
    await page.keyboard.press('Escape');
    await page.getByTestId('files-button').click();
    if (!toolHistorySeeded) {
      const nativeTools = new Client({ name: 'e2e5320-native-result-proof', version: '1.0.0' });
      await nativeTools.connect(
        await createElectronMcpStdioTransport(page, { sessionAuthority: 'snapshot' })
      );
      const outputs: NativeToolOutput[] = [];
      try {
        for (const [name, input] of [
          ['get_workspace', {}],
          ['list_files', { path: workspace.dir }],
        ] as Array<[string, Record<string, unknown>]>) {
          const response = await nativeTools.callTool({ name, arguments: input });
          expect(response.isError, JSON.stringify(response)).not.toBe(true);
          expect(response.structuredContent, JSON.stringify(response)).toMatchObject({ ok: true });
          outputs.push({
            name,
            input,
            output: (response.structuredContent as { result: Record<string, unknown> }).result,
          });
        }
      } finally {
        await nativeTools.close();
      }
      await test.info().attach('native-tool-outputs', {
        body: JSON.stringify(outputs),
        contentType: 'application/json',
      });
      await page.evaluate(
        async ({ id, title, root, outputs }) => {
          const now = Date.now();
          const db = window.electronAPI.db;
          await db.execute(
            'INSERT INTO conversations(id,title,workspace_path,created_at,updated_at) VALUES(?,?,?,?,?)',
            [id, title, root, now, now + 3]
          );
          await db.execute(
            "INSERT INTO messages(id,conversation_id,turn_id,role,content,tool_name,tool_call_id,created_at) VALUES(?,?,NULL,'user',?,NULL,NULL,?)",
            [crypto.randomUUID(), id, 'Show the retained native file and workspace results.', now]
          );
          for (const [index, output] of outputs.entries())
            await db.execute(
              "INSERT INTO messages(id,conversation_id,turn_id,role,content,tool_name,tool_call_id,created_at) VALUES(?,?,NULL,'tool',?,?,?,?)",
              [
                crypto.randomUUID(),
                id,
                JSON.stringify({ input: output.input, output: output.output, isError: false }),
                output.name,
                `${id}-${output.name}`,
                now + index + 1,
              ]
            );
          await db.execute(
            "INSERT INTO messages(id,conversation_id,turn_id,role,content,tool_name,tool_call_id,created_at) VALUES(?,?,NULL,'assistant',?,NULL,NULL,?)",
            [crypto.randomUUID(), id, 'Native results retained.', now + 3]
          );
          const app = window as unknown as {
            __chatStore: { getState(): { loadConversations(): Promise<void> } };
          };
          await app.__chatStore.getState().loadConversations();
        },
        { id: toolConversationId, title: toolConversationTitle, root: workspace.dir, outputs }
      );
      toolHistorySeeded = true;
    }
    await page.evaluate(() => window.__test!.openChatTab());
    await page.getByTestId('ai-history-button').click();
    const history = page.getByTestId('ai-history-panel');
    await expect(history).toBeVisible();
    await history.getByRole('searchbox', { name: 'Search chats' }).fill(toolConversationTitle);
    await page
      .getByRole('button', { name: `Open conversation: ${toolConversationTitle}`, exact: true })
      .click();
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      'Native results retained.'
    );
    const process = page.getByTestId('agent-trace-group-toggle');
    await expect(process).toHaveCount(1);
    if ((await process.getAttribute('aria-expanded')) === 'false') await process.click();
    for (const toolName of ['get_workspace', 'list_files']) {
      const result = page.locator(
        `[data-testid="tool-result"][data-tool-name="${toolName}"]:visible`
      );
      await expect(result).toHaveCount(1);
      await expect(result).toHaveAttribute('data-tool-status', 'completed');
      const details = result.getByTestId('tool-result-details');
      if (!(await details.isVisible())) await result.getByRole('button').first().click();
      await expect(details).toBeVisible();
      for (const [label, family] of [
        ['Managed DNA', 'dna'],
        ['Analysis.py', 'code'],
        [toolName === 'get_workspace' ? 'RNA oligo' : 'RNA oligo.primer.json', 'rna'],
        [
          toolName === 'get_workspace' ? 'Native protein' : basename(protein.artifactPath),
          'protein',
        ],
      ] as Array<[string, Family]>) {
        const labelNode = details.getByText(label, { exact: true });
        await expect(labelNode).toHaveCount(1);
        const row = labelNode.locator('..');
        await row.scrollIntoViewIfNeeded();
        await observeToolRow(theme, `tool-result-${toolName}`, label, family, row);
      }
      await capture(
        page,
        `native-${toolName}-${theme}`,
        observations.filter(
          (entry) => entry.theme === theme && entry.surface === `tool-result-${toolName}`
        )
      );
    }
    await page.getByTestId('files-button').click();
  }
  await test.info().attach('all-icon-colors', {
    body: JSON.stringify({ observations, mismatches, errors }, null, 2),
    contentType: 'application/json',
  });
  expect(mismatches, 'All surfaces are captured before assessing the approved palette').toEqual([]);
  expect(errors).toEqual([]);
});
