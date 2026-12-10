// @electron-lane macos-gpu
import type { ElectronApplication, Page } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DNAFORGE_CLI_SYSTEM_PROMPT } from '../../apps/desktop/src/shared/ai-reference-system-prompt';

import { expect, test } from './electron-fixtures';
import { e2eSessionToken } from './fixtures/session-token';
import { getApiUrl, waitForSidecar } from './helpers/accepted-assembly-mcp';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { createCapabilityClaudeFixture } from './fixtures/agent-capability-claude';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';
import { createCapabilityGrokFixture } from './fixtures/agent-capability-grok';

const PROVIDER_ANSWER = 'E2E2565_CUSTOM_COMMAND_APPLIED';

interface McpToolCallResponse {
  status: number;
  body: {
    ok?: boolean;
    status?: string;
    jobId?: string;
    result?: unknown;
    error?: unknown;
  };
}

async function callToolThroughMcp(
  page: Page,
  name: string,
  args: Record<string, unknown>,
  apiKey?: string
): Promise<McpToolCallResponse> {
  if (name === 'search_skills') {
    await expect(
      page
        .getByTestId('settings-ai-agent-capabilities')
        .getByText('Loading skills…', { exact: true })
    ).toHaveCount(0);
  }
  const apiUrl = await getApiUrl(page);
  await waitForSidecar(apiUrl);
  const headers = {
    'content-type': 'application/json',
    'X-DNAForge-Agent-Capabilities': 'read-workspace',
    ...(apiKey
      ? { 'X-DNAForge-API-Key': apiKey }
      : {
          'X-DNAForge-Session': e2eSessionToken(),
          'X-DNAForge-Agent-Identity': 'local-in-app-chat',
        }),
  };
  const response = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name, arguments: args }),
  });
  let result = {
    status: response.status,
    body: (await response.json()) as McpToolCallResponse['body'],
  };
  if (result.status === 202 || ['queued', 'running'].includes(result.body.status ?? '')) {
    const jobId = result.body.jobId;
    if (!jobId) throw new Error('Native MCP request did not return a job identity');
    await expect
      .poll(
        async () => {
          const job = await fetch(`${apiUrl}/mcp/jobs/${encodeURIComponent(jobId)}`, { headers });
          result = { status: job.status, body: (await job.json()) as McpToolCallResponse['body'] };
          return result.status === 202 || ['queued', 'running'].includes(result.body.status ?? '');
        },
        { timeout: 20_000, intervals: [50] }
      )
      .toBe(false);
  }
  return result;
}

async function readPortableSkillThroughMcp(page: Page, path: string): Promise<McpToolCallResponse> {
  return callToolThroughMcp(page, 'read_file', { path });
}

interface F25CatalogProbe {
  attempts: number;
  commits: number;
  stages: string[];
  pending: number;
  tokens: Set<string>;
  failNextRead: boolean;
  restore: () => void;
}

async function observeF25Catalog(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const install = handlers.get('agentCapabilities:installCatalogSkill');
    const list = handlers.get('agentCapabilities:listManaged');
    if (!install || !list) throw new Error('Native skill handlers missing');
    const state: F25CatalogProbe = {
      attempts: 0,
      commits: 0,
      stages: [],
      pending: 0,
      tokens: new Set(),
      failNextRead: false,
      restore: () => {
        if (state.pending) throw new Error('Native skill calls are still pending');
        ipcMain.removeHandler('agentCapabilities:installCatalogSkill');
        ipcMain.handle('agentCapabilities:installCatalogSkill', install);
        ipcMain.removeHandler('agentCapabilities:listManaged');
        ipcMain.handle('agentCapabilities:listManaged', list);
        delete (globalThis as unknown as { __f25Catalog?: F25CatalogProbe }).__f25Catalog;
      },
    };
    ipcMain.removeHandler('agentCapabilities:installCatalogSkill');
    ipcMain.handle('agentCapabilities:installCatalogSkill', async (event, ...args: unknown[]) => {
      state.attempts += 1;
      state.tokens.add(String((args[0] as { reviewToken?: string }).reviewToken));
      state.pending += 1;
      try {
        const result = (await install(event, ...args)) as { ok: boolean; stage?: string };
        if (result.ok) {
          state.commits += 1;
          state.failNextRead = true;
        } else state.stages.push(result.stage ?? 'unspecified');
        return result;
      } finally {
        state.pending -= 1;
      }
    });
    ipcMain.removeHandler('agentCapabilities:listManaged');
    ipcMain.handle('agentCapabilities:listManaged', async (event, ...args: unknown[]) => {
      if (state.failNextRead) {
        state.failNextRead = false;
        throw new Error('Synthetic post-commit inventory read failure');
      }
      return list(event, ...args);
    });
    (globalThis as unknown as { __f25Catalog?: F25CatalogProbe }).__f25Catalog = state;
  });
}

async function f25CatalogState(app: ElectronApplication) {
  return app.evaluate(() => {
    const state = (globalThis as unknown as { __f25Catalog?: F25CatalogProbe }).__f25Catalog;
    if (!state) throw new Error('Native skill observer missing');
    return {
      attempts: state.attempts,
      commits: state.commits,
      stages: state.stages,
      pending: state.pending,
      uniqueTokens: state.tokens.size,
    };
  });
}

async function restoreF25Catalog(app: ElectronApplication) {
  await expect.poll(async () => (await f25CatalogState(app)).pending).toBe(0);
  await app.evaluate(() =>
    (globalThis as unknown as { __f25Catalog?: F25CatalogProbe }).__f25Catalog?.restore()
  );
}

function effectiveMatches(
  response: McpToolCallResponse
): Array<{ locator: string; context: string }> {
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.body, JSON.stringify(response.body)).toMatchObject({
    ok: true,
    status: 'completed',
  });
  const envelope = response.body.result as {
    result?: { ok?: boolean; matches?: Array<{ locator: string; context: string }> };
  };
  expect(envelope).toMatchObject({ result: { ok: true } });
  const result = envelope.result!;
  if (!Array.isArray(result.matches)) throw new Error('Native search returned no match collection');
  return result.matches;
}

async function openSettings(page: Page): Promise<void> {
  if (
    !(await page
      .getByTestId('settings-panel')
      .isVisible()
      .catch(() => false))
  ) {
    await page.getByTestId('settings-button').click();
  }
  await expect(page.getByTestId('settings-panel')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('settings-nav-ai').click();
  await expect(page.getByTestId('settings-section-ai')).toBeVisible();
  const capabilities = page.getByTestId('settings-ai-agent-capabilities');
  await capabilities.scrollIntoViewIfNeeded();
  await expect(capabilities).toBeVisible();
}

async function openChat(page: Page): Promise<void> {
  const fullChat = page.getByTestId('full-chat-view');
  const composer = page.getByTestId('chat-composer');
  const modelSelector = page.getByTestId('model-selector-button');

  await expect(async () => {
    if (!(await fullChat.isVisible().catch(() => false))) {
      await page.getByTestId('ai-tools-button').click({ timeout: 5_000 });
    }
    await expect(fullChat).toBeVisible({ timeout: 5_000 });
    await expect(composer).toBeVisible({ timeout: 5_000 });
    await expect(modelSelector).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('settings-panel')).toBeHidden({ timeout: 5_000 });
  }).toPass({ timeout: 20_000 });
}

async function selectCodex(page: Page): Promise<void> {
  const modelSelector = page.getByTestId('model-selector-button');
  await modelSelector.click();
  const option = page.getByTestId('chat-assistant-route-option-codex-cli');
  await expect(option).not.toContainText(/checking|needs login|install cli/i, {
    timeout: 30_000,
  });
  await option.click();
  await expect(page.getByTestId('chat-cli-secondary-options')).toBeVisible({ timeout: 20_000 });
}

type S1Event = { event: string; properties?: Record<string, unknown> };
interface S1Collector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): S1Event[];
  waitForAcceptedEvent(
    predicate: (row: S1Event) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<S1Event>;
  findLeaks(values: string[], options?: { after?: number; trafficAfter?: number }): unknown[];
  close(): Promise<void>;
}
let s1Collector: S1Collector;
let s1PreviousEnv: Record<string, string | undefined>;
// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
test.beforeAll(async ({}, info) => {
  const ingestionLedger = info.outputPath('posthog-ingestion.jsonl');
  writeFileSync(ingestionLedger, '', { mode: 0o600 });
  const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
      ledgerPath: string;
    }): Promise<S1Collector>;
  }>;
  const module = await load(
    pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const apiKey = ['phc', 'e2e3378', 'skills', 'authority'].join('_');
  s1Collector = await module.startPostHogTestCollector({
    apiKey,
    allowedOrigin: 'file://',
    ledgerPath: ingestionLedger,
  });
  const env = {
    POSTHOG_API_KEY: apiKey,
    POSTHOG_HOST: s1Collector.url,
    DNAFORGE_TELEMETRY_CANARY_ID: '33780000-0000-4000-8000-000000000059',
  };
  s1PreviousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
});
test.afterAll(async () => {
  for (const [key, value] of Object.entries(s1PreviousEnv ?? {})) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await s1Collector?.close();
});
async function s1Enable(page: Page) {
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<boolean> } }
      ).__test.setAnalyticsConsent(true)
    )
  ).toBe(true);
  const after = s1Collector.cursor();
  const notBefore = await page.evaluate(() => Date.now());
  await page.evaluate(() =>
    window.electronAPI.agentCapabilities.discover({
      provider: 'codex-sdk',
      workspacePath: null,
      conversationId: null,
    })
  );

  return await s1Collector.waitForAcceptedEvent(
    (row) =>
      row.event === 'skill_operation_observed' &&
      row.properties?.skills_action === 'discover' &&
      row.properties?.skills_stage === 'owner_return' &&
      row.properties?.skills_result === 'runtime_returned' &&
      row.properties?.skills_authority === 'runtime_snapshot' &&
      typeof row.properties?.occurred_at_ms === 'number' &&
      row.properties.occurred_at_ms >= notBefore,
    { after, timeoutMs: 15_000 }
  );
}
// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus || !s1Collector) return;
  writeFileSync(
    info.outputPath('skill-observations.json'),
    JSON.stringify(
      s1Collector
        .eventsSince(0)
        .filter((row) => row.event === 'skill_operation_observed')
        .map((row) =>
          Object.fromEntries(
            Object.entries(row.properties ?? {}).filter(
              ([key]) => key.startsWith('skills_') || key === 'operation_id'
            )
          )
        ),
      null,
      2
    )
  );
});
async function s1Event(action: string, stage: string, result: string, after: number) {
  return s1Collector.waitForAcceptedEvent(
    (row) =>
      row.event === 'skill_operation_observed' &&
      row.properties?.skills_action === action &&
      row.properties?.skills_stage === stage &&
      row.properties?.skills_result === result,
    { after, timeoutMs: 15_000 }
  );
}
function s1PrivateValues(rows: unknown[]): string[] {
  const values: string[] = [];
  for (const value of rows) {
    if (!value || typeof value !== 'object') continue;
    const row = value as Record<string, unknown>;
    for (const key of [
      'id',
      'name',
      'instructions',
      'workspacePath',
      'directoryPath',
      'contentDigest',
    ])
      if (typeof row[key] === 'string' && row[key]) values.push(row[key] as string);
    const source = row.source as Record<string, unknown> | null;
    for (const key of ['repositoryUrl', 'skillPath', 'revision'])
      if (typeof source?.[key] === 'string' && source[key]) values.push(source[key] as string);
  }
  return values;
}
function s1Privacy(after: number, trafficAfter: number, privateValues: string[]) {
  const rows = s1Collector
    .eventsSince(after)
    .filter((row) => row.event === 'skill_operation_observed');
  expect(rows.length).toBeGreaterThan(0);
  const seen = new Set<string>();
  for (const row of rows) {
    expect(row.properties?.skills_task_reuse).toBe('not_attested');
    expect(row.properties?.skills_operation_relation).toBe('observation_only_native_not_exported');
    expect(row.properties?.operation_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
    );
    const key = `${row.properties?.operation_id}:${row.properties?.skills_stage}`;
    expect(seen.has(key), key).toBe(false);
    seen.add(key);
    expect(privateValues).not.toContain(row.properties?.operation_id);
  }

  expect(s1Collector.findLeaks(privateValues.filter(Boolean), { after, trafficAfter })).toEqual([]);
}

test.describe('agent capability controls', () => {
  let claude: ReturnType<typeof createCapabilityClaudeFixture>;
  let codex: ReturnType<typeof createCapabilityCodexFixture>;
  let grok: ReturnType<typeof createCapabilityGrokFixture>;
  let originalClaudePath: string | undefined;
  let originalClaudeConfigDirectory: string | undefined;
  let originalCodexPath: string | undefined;
  let originalCodexHome: string | undefined;
  let originalGrokPath: string | undefined;
  let originalGrokHome: string | undefined;
  let originalSkillCatalogRoot: string | undefined;
  let skillCatalogRoot: string;

  const TITLE_PROMPT_PREFIX = 'Name this conversation for a chat history list.';
  function chatTurnInvocations() {
    return codex
      .readInvocations()
      .filter((invocation) => !invocation.prompt.startsWith(TITLE_PROMPT_PREFIX));
  }

  test.beforeAll(() => {
    claude = createCapabilityClaudeFixture();
    codex = createCapabilityCodexFixture();
    grok = createCapabilityGrokFixture();
    originalClaudePath = process.env.DNAFORGE_CLAUDE_CODE_PATH;
    originalClaudeConfigDirectory = process.env.CLAUDE_CONFIG_DIR;
    originalCodexPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    originalGrokPath = process.env.DNAFORGE_GROK_PATH;
    originalGrokHome = process.env.GROK_HOME;
    originalSkillCatalogRoot = process.env.DNAFORGE_E2E_SKILL_CATALOG_ROOT;

    const nativeSkillDirectory = join(codex.codexHomeDirectory, 'skills', 'tdd');
    mkdirSync(join(nativeSkillDirectory, 'references'), { recursive: true });
    writeFileSync(
      join(nativeSkillDirectory, 'SKILL.md'),
      [
        '---',
        'name: tdd',
        'description: Write a failing test before implementation.',
        '---',
        '',
        '# Native TDD workflow',
        '',
        ...Array.from(
          { length: 90 },
          (_, index) => `${index + 1}. Inspect one observable behavior before changing code.`
        ),
        '',
        'END OF COMPLETE NATIVE SKILL',
      ].join('\n')
    );
    writeFileSync(
      join(nativeSkillDirectory, 'references', 'checklist.md'),
      'Write the failing assertion, make it pass, and protect the regression.\n'
    );

    skillCatalogRoot = mkdtempSync(join(tmpdir(), 'dnaforge-biology-skill-catalog-'));
    const catalogSkillDirectory = join(skillCatalogRoot, 'skills', 'crispr-guide-audit');
    mkdirSync(join(catalogSkillDirectory, 'references'), { recursive: true });
    mkdirSync(join(catalogSkillDirectory, 'scripts'), { recursive: true });
    writeFileSync(
      join(catalogSkillDirectory, 'SKILL.md'),
      [
        '---',
        'name: crispr-guide-audit',
        'description: Audit CRISPR guide candidates before ordering.',
        'license: MIT',
        'compatibility: Requires candidate guide sequences.',
        'metadata:',
        '  version: "1.4.0"',
        '  model_license: CC-BY-NC-SA-4.0',
        'allowed-tools: Read Bash(bowtie:*)',
        '---',
        '',
        'Apply the catalog CRISPR guide audit before answering.',
        'Read references/checklist.md and report off-target assumptions.',
        '',
      ].join('\n')
    );
    writeFileSync(
      join(catalogSkillDirectory, 'references', 'checklist.md'),
      'Check PAM compatibility and likely off-target sites.\n'
    );
    writeFileSync(
      join(catalogSkillDirectory, 'scripts', 'check.sh'),
      '#!/usr/bin/env bash\nprintf "fixture only\\n"\n'
    );

    process.env.DNAFORGE_CLAUDE_CODE_PATH = claude.executablePath;
    process.env.CLAUDE_CONFIG_DIR = claude.configDirectory;
    process.env.DNAFORGE_CODEX_PATH = codex.executablePath;
    process.env.CODEX_HOME = codex.codexHomeDirectory;
    process.env.DNAFORGE_GROK_PATH = grok.executablePath;
    process.env.GROK_HOME = grok.homeDirectory;
    process.env.DNAFORGE_E2E_SKILL_CATALOG_ROOT = skillCatalogRoot;
  });

  test.afterAll(() => {
    if (originalClaudePath === undefined) delete process.env.DNAFORGE_CLAUDE_CODE_PATH;
    else process.env.DNAFORGE_CLAUDE_CODE_PATH = originalClaudePath;
    if (originalClaudeConfigDirectory === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDirectory;
    if (originalCodexPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalCodexPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    if (originalGrokPath === undefined) delete process.env.DNAFORGE_GROK_PATH;
    else process.env.DNAFORGE_GROK_PATH = originalGrokPath;
    if (originalGrokHome === undefined) delete process.env.GROK_HOME;
    else process.env.GROK_HOME = originalGrokHome;
    if (originalSkillCatalogRoot === undefined) delete process.env.DNAFORGE_E2E_SKILL_CATALOG_ROOT;
    else process.env.DNAFORGE_E2E_SKILL_CATALOG_ROOT = originalSkillCatalogRoot;
    rmSync(skillCatalogRoot, { recursive: true, force: true });
    claude.cleanup();
    codex.cleanup();
    grok.cleanup();
  });

  test.beforeEach(() => {
    claude.resetRecords();
    codex.resetRecords();
    grok.resetRecords();
  });

  test('re-reviews a consumed native update token, preserves old files, and separates committed update from failed readback', async ({
    page,
    electronApp,
    relaunchElectron,
  }) => {
    test.setTimeout(180_000);
    await s1Enable(page);
    const s1After = s1Collector.cursor();
    const s1TrafficAfter = s1Collector.trafficCursor();
    const documentPath = join(skillCatalogRoot, 'skills', 'crispr-guide-audit', 'SKILL.md');
    const referencePath = join(
      skillCatalogRoot,
      'skills',
      'crispr-guide-audit',
      'references',
      'checklist.md'
    );
    const heldPath = `${referencePath}.held`;
    const markerPath = join(skillCatalogRoot, '.fixture-revision');
    const beforeDocument = readFileSync(documentPath, 'utf8');
    let held = false;
    let restored = false;
    const initial = await page.evaluate(async () => {
      const api = window.electronAPI.agentCapabilities;
      const browsed = await api.browseSkillPack({ packId: 'fixture-biology' });
      if (!browsed.ok) throw new Error(browsed.error);
      const review = await api.reviewCatalogSkill({
        snapshotId: browsed.snapshot.snapshotId,
        skillId: 'skills/crispr-guide-audit',
      });
      if (!review.ok) throw new Error(review.error);
      const installed = await api.installCatalogSkill({
        reviewToken: review.reviewToken,
        provider: 'all',
        scope: 'global',
        workspacePath: null,
      });
      if (!installed.ok) throw new Error(installed.error);
      const disabled = await api.setSkillEnabled({ id: installed.skillId, enabled: false });
      if (!disabled.ok) throw new Error(disabled.error);
      return (await api.listManaged({ workspacePath: null, conversationId: null })).skills.find(
        (skill) => skill.id === installed.skillId
      )!;
    });
    expect(initial.source?.revision).toBe('b'.repeat(40));
    expect(initial.enabled).toBe(false);
    await observeF25Catalog(electronApp);
    try {
      writeFileSync(documentPath, `${beforeDocument}\nF25 revision C fixture instructions.\n`);
      writeFileSync(markerPath, 'c'.repeat(40));
      await openSettings(page);
      const manager = page.getByTestId('settings-ai-agent-capabilities');
      await manager.getByRole('button', { name: 'Available skills' }).click();
      await manager.getByRole('button', { name: 'Refresh skill sources' }).click();
      await manager.getByRole('button', { name: 'Installed skills' }).click();
      await manager.getByRole('searchbox', { name: 'Search skills' }).fill('crispr-guide-audit');
      await manager.getByRole('button', { name: 'View crispr-guide-audit' }).click();
      let details = manager.getByRole('region', { name: 'Skill details' });
      await expect(details).toContainText('cccccccccccc');
      await expect(details).toContainText('F25 revision C fixture instructions.');

      await manager.getByRole('button', { name: 'Available skills' }).click();
      expect((await f25CatalogState(electronApp)).attempts).toBe(0);
      const cancelled = await s1Event('cancel', 'owner_return', 'cancelled', s1After);
      expect(cancelled.properties).toMatchObject({
        skills_source: 'catalog',
        skills_authority: 'surface',
        skills_installed: 'not_attested',
      });
      await manager.getByRole('button', { name: 'Installed skills' }).click();
      await manager.getByRole('searchbox', { name: 'Search skills' }).fill('crispr-guide-audit');
      await manager.getByRole('button', { name: 'View crispr-guide-audit' }).click();
      details = manager.getByRole('region', { name: 'Skill details' });
      await expect(
        details.getByRole('button', { name: 'Update crispr-guide-audit' })
      ).toBeEnabled();
      renameSync(referencePath, heldPath);
      held = true;
      await details.getByRole('button', { name: 'Update crispr-guide-audit' }).click();
      await expect(details).toContainText('Installation stopped during download.');
      expect(await f25CatalogState(electronApp)).toMatchObject({
        attempts: 1,
        commits: 0,
        stages: ['download'],
        uniqueTokens: 1,
      });
      const retained = await page.evaluate(
        (id) =>
          window.electronAPI.agentCapabilities
            .listManaged({ workspacePath: null, conversationId: null })
            .then((snapshot) => snapshot.skills.find((skill) => skill.id === id)),
        initial.id
      );
      expect(retained).toMatchObject({
        id: initial.id,
        enabled: false,
        source: { revision: 'b'.repeat(40) },
        contentDigest: initial.contentDigest,
      });
      expect(readFileSync(join(initial.directoryPath, 'SKILL.md'), 'utf8')).toBe(beforeDocument);
      renameSync(heldPath, referencePath);
      held = false;
      await details.getByRole('button', { name: 'Review skill again' }).click();
      await expect(
        details.getByRole('button', { name: 'Update crispr-guide-audit' })
      ).toBeEnabled();
      expect((await f25CatalogState(electronApp)).attempts).toBe(1);
      await details.getByRole('button', { name: 'Update crispr-guide-audit' }).click();
      await expect(manager).toContainText(
        'Skill installed. Refresh the installed skills to check the current list.'
      );
      expect(await f25CatalogState(electronApp)).toMatchObject({
        attempts: 2,
        commits: 1,
        uniqueTokens: 2,
        pending: 0,
      });
      await manager.getByRole('button', { name: 'Refresh installed skills' }).click();
      await expect(
        manager.getByRole('switch', { name: 'Turn on crispr-guide-audit from DNAForge' })
      ).toBeVisible();
      expect((await f25CatalogState(electronApp)).attempts).toBe(2);
      const updated = await page.evaluate(
        (id) =>
          window.electronAPI.agentCapabilities
            .listManaged({ workspacePath: null, conversationId: null })
            .then((snapshot) => snapshot.skills.find((skill) => skill.id === id)),
        initial.id
      );
      expect(updated).toMatchObject({
        id: initial.id,
        enabled: false,
        source: { revision: 'c'.repeat(40) },
      });
      expect(updated!.contentDigest).not.toBe(initial.contentDigest);
      expect(readFileSync(join(initial.directoryPath, 'SKILL.md'), 'utf8')).toContain(
        'F25 revision C fixture instructions.'
      );
      const committed = await s1Event('update', 'mutation', 'manifest_committed', s1After);
      expect(committed.properties).toMatchObject({
        skills_source: 'catalog',
        skills_host: 'all',
        skills_scope: 'global',
        skills_installed: 'installed',
        skills_stored_enablement: 'disabled',
        skills_effective_enablement: 'not_attested',
        skills_authority: 'committed_domain_receipt',
        skills_occurrence_clock: 'native_domain',
        skills_task_reuse: 'not_attested',
      });
      await s1Event('install', 'owner_return', 'failed', s1After);
      await s1Event('install', 'owner_return', 'accepted', s1After);
      await s1Event('install', 'readback', 'inventory_unavailable', s1After);
      s1Privacy(s1After, s1TrafficAfter, [
        ...s1PrivateValues([initial, updated]),
        documentPath,
        referencePath,
        'F25 revision C fixture instructions.',
      ]);
      await restoreF25Catalog(electronApp);
      restored = true;
      page = await relaunchElectron();
      const reopened = await page.evaluate(
        (id) =>
          window.electronAPI.agentCapabilities
            .listManaged({ workspacePath: null, conversationId: null })
            .then((snapshot) => snapshot.skills.find((skill) => skill.id === id)),
        initial.id
      );
      expect(reopened).toMatchObject({
        id: initial.id,
        enabled: false,
        source: { revision: 'c'.repeat(40) },
        contentDigest: updated!.contentDigest,
      });
      const restartedAfter = s1Collector.cursor();
      const restartedNotBefore = await page.evaluate(() => Date.now());
      const restartedDiscovery = await s1Enable(page);
      expect(restartedDiscovery.properties).toMatchObject({
        skills_action: 'discover',
        skills_stage: 'owner_return',
        skills_result: 'runtime_returned',
        skills_authority: 'runtime_snapshot',
      });
      expect(restartedDiscovery.properties?.occurred_at_ms).toEqual(expect.any(Number));
      expect(restartedDiscovery.properties!.occurred_at_ms as number).toBeGreaterThanOrEqual(
        restartedNotBefore
      );
      expect(s1Collector.eventsSince(restartedAfter)).toContainEqual(restartedDiscovery);

      s1Privacy(s1After, s1TrafficAfter, [
        ...s1PrivateValues([initial, updated, reopened]),
        documentPath,
        referencePath,
        'F25 revision C fixture instructions.',
      ]);
    } finally {
      if (held) renameSync(heldPath, referencePath);
      writeFileSync(documentPath, beforeDocument);
      rmSync(markerPath, { force: true });
      if (!restored) await restoreF25Catalog(electronApp);
    }
  });

  test.describe('multi-folder native restart', () => {
    test.use({ startupMode: 'production-empty' });

    test('shares disabled workspace precedence across native discovery, UI and exact instruction reads in two folders after restart', async ({
      page,
      workspace,
      relaunchElectron,
    }) => {
      // Two folders and an app restart take 150-180 s on a standard macOS runner.
      test.setTimeout(300_000);
      const modelTurns = chatTurnInvocations().length;

      await expect
        .poll(
          () => page.evaluate(() => localStorage.getItem('waypoint:example-workspace-seeded')),
          { timeout: 90_000 }
        )
        .toBe('1');
      await page.evaluate(async (root) => {
        const rows = await window.electronAPI.db.select<{ path: string }[]>(
          'SELECT path FROM workspaces WHERE path != ? AND archived_at IS NULL AND trashed_at IS NULL',
          [root]
        );
        const store = (
          window as unknown as {
            __workspaceStore: {
              getState(): { removeFolder(path: string): void };
            };
          }
        ).__workspaceStore;
        for (const row of rows) {
          await (
            window as unknown as {
              __test: { waitForNativeDocumentReadiness(): Promise<void> };
            }
          ).__test.waitForNativeDocumentReadiness();
          const result = await window.electronAPI.workspace.transitionLifecycle({
            action: 'archive-by-path',
            repoPath: row.path,
          });
          if (result.changed !== 1) throw new Error('Synthetic startup project was not archived');
          store.getState().removeFolder(row.path);
        }
      }, workspace.dir);
      await expect
        .poll(() =>
          page.evaluate(() =>
            (
              window as unknown as { __test: { getWorkspaceRootPaths(): string[] } }
            ).__test.getWorkspaceRootPaths()
          )
        )
        .toEqual([workspace.dir]);
      await s1Enable(page);
      const s1After = s1Collector.cursor();
      const s1TrafficAfter = s1Collector.trafficCursor();
      const name = 'fixture-effective-audit';
      const saved = await page.evaluate(
        async ({ name }) => {
          const api = window.electronAPI.agentCapabilities;
          const result = await api.saveSkill({
            name,
            description: 'Fixture effective audit review.',
            instructions: 'GLOBAL F25 FIXTURE BODY',
            provider: 'all',
            scope: 'global',
            workspacePath: null,
            enabled: true,
          });
          if (!result.ok) throw new Error(result.error);
          return (await api.listManaged({ workspacePath: null, conversationId: null })).skills.find(
            (skill) => skill.name === name
          )!;
        },
        { name }
      );
      const originalMatches = effectiveMatches(
        await callToolThroughMcp(page, 'search_skills', { query: name, provider: 'codex-sdk' })
      );
      expect(originalMatches).toHaveLength(1);
      const oldGlobalLocator = originalMatches[0].locator;
      expect(
        JSON.stringify((await readPortableSkillThroughMcp(page, oldGlobalLocator)).body)
      ).toContain('GLOBAL F25 FIXTURE BODY');
      const secondRoot = await page.evaluate(async () => {
        const project = await window.electronAPI.workspace.createEmptyWorkspace({
          name: 'F25 second fixture context',
        });
        const root = (project as unknown as { rootPath: string }).rootPath;
        const bridge = (
          window as unknown as {
            __test: {
              openProjectSourceForTest: (
                source: { kind: 'local-folder'; path: string },
                options: { inPlace: boolean; replaceCurrent: boolean; telemetrySource: string }
              ) => Promise<unknown>;
              getWorkspaceRootPaths: () => string[];
            };
          }
        ).__test;
        await bridge.openProjectSourceForTest(
          { kind: 'local-folder', path: root },
          { inPlace: true, replaceCurrent: false, telemetrySource: 'e2e' }
        );
        if (!bridge.getWorkspaceRootPaths().includes(root))
          throw new Error('Second fixture context was not mounted');
        return root;
      });

      const apiUrl = await getApiUrl(page);
      const manageGrant = async (path: string, method: string, body?: unknown) => {
        const response = await page.evaluate(
          async (request) => {
            const result = await fetch(request.url, {
              method: request.method,
              headers: { 'content-type': 'application/json' },
              ...(request.body === undefined ? {} : { body: request.body }),
            });
            return { status: result.status, body: await result.json() };
          },
          {
            url: `${apiUrl}/agent-grants${path}`,
            method,
            body: body === undefined ? undefined : JSON.stringify(body),
          }
        );
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return response.body;
      };
      const scopedGrant = await manageGrant('/local-mcp', 'POST', {
        label: 'F25 explicit project scope fixture',
      });
      if (typeof scopedGrant.apiKey !== 'string' || typeof scopedGrant.grant?.id !== 'string')
        throw new Error('Native MCP grant fixture did not return an identity');
      try {
        await manageGrant('/local-mcp/bind', 'POST', {
          grantId: scopedGrant.grant.id,
          workspaceId: `folder:${JSON.stringify(workspace.dir)}`,
          workspaceLabel: 'F25 first project fixture',
        });
        const firstOnly = await callToolThroughMcp(page, 'get_workspace', {}, scopedGrant.apiKey);
        expect(firstOnly.body).toMatchObject({ ok: true, status: 'completed' });
        const scopedWorkspace = firstOnly.body.result as {
          result?: { projects?: Array<{ path: string }> };
        };
        expect(scopedWorkspace.result?.projects?.map((project) => project.path)).toEqual([
          workspace.dir,
        ]);
        expect(JSON.stringify(firstOnly.body)).not.toContain(secondRoot);
        expect(
          effectiveMatches(
            await callToolThroughMcp(
              page,
              'search_skills',
              {
                query: name,
                provider: 'codex-sdk',
              },
              scopedGrant.apiKey
            )
          )
        ).toHaveLength(1);
        await manageGrant('/local-mcp/bind', 'POST', {
          grantId: scopedGrant.grant.id,
          workspaceId: `folder:${JSON.stringify(join(workspace.dir, 'F25 unavailable project'))}`,
          workspaceLabel: 'F25 unavailable project fixture',
        });
        const oldScope = await callToolThroughMcp(
          page,
          'search_skills',
          {
            query: name,
            provider: 'codex-sdk',
          },
          scopedGrant.apiKey
        );
        expect(oldScope).toMatchObject({
          status: 200,
          body: { ok: false, status: 'failed', error: { code: 'WRONG_WORKSPACE' } },
        });
      } finally {
        await manageGrant(`/${encodeURIComponent(scopedGrant.grant.id)}`, 'DELETE');
      }

      const restartCollection = async () => {
        const app = await relaunchElectron(undefined, 'app');
        const restored = await app.firstWindow();
        await restored.waitForLoadState('domcontentloaded');
        await restored.waitForFunction(
          () =>
            typeof (window as unknown as { __test?: { getWorkspaceRootPaths?: unknown } }).__test
              ?.getWorkspaceRootPaths === 'function'
        );
        await expect
          .poll(() =>
            restored.evaluate(() =>
              (
                window as unknown as { __test: { getWorkspaceRootPaths(): string[] } }
              ).__test.getWorkspaceRootPaths()
            )
          )
          .toEqual(expect.arrayContaining([workspace.dir, secondRoot]));
        return restored;
      };
      page = await restartCollection();
      await s1Enable(page);

      const override = await page.evaluate(
        async ({ name, root }) => {
          const api = window.electronAPI.agentCapabilities;
          const result = await api.saveSkill({
            name,
            description: 'Fixture effective audit review.',
            instructions: 'WORKSPACE F25 FIXTURE BODY',
            provider: 'all',
            scope: 'workspace',
            workspacePath: root,
            enabled: false,
          });
          if (!result.ok) throw new Error(result.error);
          return (await api.listManaged({ workspacePath: root, conversationId: null })).skills.find(
            (skill) => skill.name === name && skill.scope === 'workspace'
          )!;
        },
        { name, root: workspace.dir }
      );
      const roots = await page.evaluate(() =>
        (
          window as unknown as { __test: { getWorkspaceRootPaths: () => string[] } }
        ).__test.getWorkspaceRootPaths()
      );
      expect(roots).toEqual(expect.arrayContaining([workspace.dir, secondRoot]));
      const discovery = await page.evaluate(
        (root) =>
          window.electronAPI.agentCapabilities.discover({
            provider: 'codex-sdk',
            workspacePath: root,
            conversationId: null,
            forceRefresh: true,
          }),
        workspace.dir
      );
      expect(discovery.controls.find((control) => control.nativeId === name)).toMatchObject({
        source: `dnaforge-skill:${override.id}`,
        availability: { state: 'disabled-by-policy' },
        stages: { invocable: false },
      });
      await openSettings(page);
      const manager = page.getByTestId('settings-ai-agent-capabilities');
      await manager.getByRole('searchbox', { name: 'Search skills' }).fill(name);
      await expect(
        manager.getByRole('switch', { name: `Turn on ${name} from DNAForge` })
      ).toBeVisible();
      const inherited = effectiveMatches(
        await callToolThroughMcp(page, 'search_skills', { query: name, provider: 'codex-sdk' })
      );
      expect(inherited).toHaveLength(1);
      expect(
        JSON.stringify((await readPortableSkillThroughMcp(page, inherited[0].locator)).body)
      ).toContain('GLOBAL F25 FIXTURE BODY');
      expect((await readPortableSkillThroughMcp(page, oldGlobalLocator)).body).toMatchObject({
        ok: false,
        status: 'failed',
      });
      await manager.getByRole('switch', { name: `Turn on ${name} from DNAForge` }).click();
      await expect(
        manager.getByRole('switch', { name: `Turn off ${name} from DNAForge` })
      ).toBeVisible();
      const both = effectiveMatches(
        await callToolThroughMcp(page, 'search_skills', { query: name, provider: 'codex-sdk' })
      );
      expect(both).toHaveLength(2);
      const loaded = await Promise.all(
        both.map((match) => readPortableSkillThroughMcp(page, match.locator))
      );
      expect(
        loaded
          .map((value) => JSON.stringify(value.body))
          .filter((value) => value.includes('WORKSPACE F25 FIXTURE BODY'))
      ).toHaveLength(1);
      expect(
        loaded
          .map((value) => JSON.stringify(value.body))
          .filter((value) => value.includes('GLOBAL F25 FIXTURE BODY'))
      ).toHaveLength(1);
      const staleLocators = both.map((match) => match.locator);
      const changed = await page.evaluate(
        async ({ skill, root }) =>
          window.electronAPI.agentCapabilities.saveSkill({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            instructions: 'WORKSPACE F25 REVISION TWO',
            provider: skill.provider,
            scope: 'workspace',
            workspacePath: root,
            enabled: true,
          }),
        { skill: override, root: workspace.dir }
      );
      expect(changed).toMatchObject({ ok: true });
      for (const locator of staleLocators)
        expect((await readPortableSkillThroughMcp(page, locator)).body).toMatchObject({
          ok: false,
          status: 'failed',
        });
      page = await restartCollection();
      const reopened = await page.evaluate(
        async ({ root, second }) => {
          const bridge = (
            window as unknown as {
              __test: {
                openProjectSourceForTest: (
                  source: { kind: 'local-folder'; path: string },
                  options: { inPlace: boolean; replaceCurrent: boolean; telemetrySource: string }
                ) => Promise<unknown>;
              };
            }
          ).__test;
          await bridge.openProjectSourceForTest(
            { kind: 'local-folder', path: second },
            { inPlace: true, replaceCurrent: false, telemetrySource: 'e2e' }
          );
          return window.electronAPI.agentCapabilities.listManaged({
            workspacePath: root,
            conversationId: null,
          });
        },
        { root: workspace.dir, second: secondRoot }
      );
      expect(reopened.skills.find((skill) => skill.id === override.id)).toMatchObject({
        enabled: true,
        instructions: 'WORKSPACE F25 REVISION TWO',
      });
      expect(reopened.skills.find((skill) => skill.id === saved.id)).toMatchObject({
        enabled: true,
        instructions: 'GLOBAL F25 FIXTURE BODY',
      });
      const afterRestart = effectiveMatches(
        await callToolThroughMcp(page, 'search_skills', { query: name, provider: 'codex-sdk' })
      );
      expect(afterRestart).toHaveLength(2);
      await s1Enable(page);
      const restartedAfter = s1Collector.cursor();
      const restartedNotBefore = await page.evaluate(() => Date.now());
      expect(
        JSON.stringify(
          await Promise.all(
            afterRestart.map((match) => readPortableSkillThroughMcp(page, match.locator))
          )
        )
      ).toContain('WORKSPACE F25 REVISION TWO');
      await expect
        .poll(
          () =>
            s1Collector
              .eventsSince(restartedAfter)
              .filter(
                (row) =>
                  row.event === 'skill_operation_observed' &&
                  row.properties?.skills_stage === 'instruction' &&
                  row.properties?.skills_result === 'instruction_returned' &&
                  row.properties?.skills_authority === 'approved_locator_read' &&
                  typeof row.properties?.occurred_at_ms === 'number' &&
                  row.properties.occurred_at_ms >= restartedNotBefore
              ).length,
          { timeout: 15_000 }
        )
        .toBe(2);
      await s1Event('instruction_load', 'instruction', 'instruction_refused', s1After);
      s1Privacy(s1After, s1TrafficAfter, [
        ...s1PrivateValues([saved, override, ...reopened.skills]),
        workspace.dir,
        secondRoot,
        oldGlobalLocator,
        ...staleLocators,
        ...afterRestart.map((match) => match.locator),
        'GLOBAL F25 FIXTURE BODY',
        'WORKSPACE F25 FIXTURE BODY',
        'WORKSPACE F25 REVISION TWO',
      ]);

      expect(chatTurnInvocations()).toHaveLength(modelTurns);
    });
  });

  test('manages imported, catalog, local, and CLI skills in one browser', async ({
    page,
    electronApp,
    workspace,
  }, testInfo) => {
    test.setTimeout(300_000);
    await s1Enable(page);
    const s1After = s1Collector.cursor();
    const s1TrafficAfter = s1Collector.trafficCursor();
    const skillDirectory = join(workspace.dir, '.skill-fixtures', 'imported-primer-audit');
    mkdirSync(join(skillDirectory, 'references'), { recursive: true });
    writeFileSync(
      join(skillDirectory, 'SKILL.md'),
      [
        '---',
        'name: imported-primer-audit',
        'description: Apply the imported primer-ordering checklist.',
        '---',
        '',
        'Apply the imported primer checklist before recommending an order.',
        'Read references/checklist.md when the request concerns primer ordering.',
        '',
      ].join('\n')
    );
    writeFileSync(
      join(skillDirectory, 'references', 'checklist.md'),
      'Require specificity, melting temperature, and product-size checks.\n'
    );

    await page.evaluate(async () => {
      for (let index = 0; index < 18; index += 1) {
        const result = await window.electronAPI.agentCapabilities.saveSkill({
          name: `scroll-fixture-${String(index).padStart(2, '0')}`,
          description: `Visible scrolling fixture ${index}.`,
          instructions: `Apply fixture ${index} only when its description matches.`,
          provider: 'all',
          scope: 'global',
          workspacePath: null,
          enabled: true,
        });
        if (!result.ok) throw new Error(result.error);
      }
    });

    await openSettings(page);
    const capabilities = page.getByTestId('settings-ai-agent-capabilities');
    await expect(capabilities.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
    await expect(capabilities.getByText('Prompt shortcuts', { exact: true })).toHaveCount(0);
    await expect(capabilities.getByText('Saved context', { exact: true })).toHaveCount(0);
    await expect(capabilities.getByText('Provider extensions', { exact: true })).toHaveCount(0);
    await expect(capabilities.getByText('CLI host coverage', { exact: true })).toHaveCount(0);
    await expect(capabilities.getByRole('button', { name: 'Installed skills' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    const toolbar = capabilities.getByTestId('skill-browser-toolbar');
    const controls = capabilities.getByTestId('skill-browser-controls');
    const inventoryScroll = capabilities.getByTestId('skill-inventory-scroll');
    const detailsColumn = capabilities.getByTestId('skill-details-column');
    const inventory = capabilities.getByRole('list', { name: 'Skill inventory' });
    await expect(inventory.getByRole('button', { name: 'View scroll-fixture-17' })).toBeAttached({
      timeout: 30_000,
    });
    await expect(inventoryScroll).toHaveCSS('overflow-y', 'auto');
    await expect(detailsColumn).toHaveCSS('overflow-y', 'auto');
    await expect(toolbar).not.toHaveCSS('overflow-y', 'auto');
    await expect(controls).not.toHaveCSS('overflow-y', 'auto');
    const toolbarTop = (await toolbar.boundingBox())!.y;
    const inventoryMetrics = await inventoryScroll.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(inventoryMetrics.scrollHeight).toBeGreaterThan(inventoryMetrics.clientHeight);
    await inventoryScroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect((await toolbar.boundingBox())!.y).toBeCloseTo(toolbarTop, 0);

    const search = capabilities.getByRole('searchbox', { name: 'Search skills' });
    await search.fill('tdd');
    const nativeTddRow = inventory.locator('li').filter({ hasText: 'Codex' });
    await expect(nativeTddRow.getByRole('button', { name: 'View tdd' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      nativeTddRow.getByRole('switch', { name: 'Turn off tdd from Codex' })
    ).toBeVisible();
    await nativeTddRow.getByRole('button', { name: 'View tdd' }).click();
    const nativeDetails = capabilities.getByRole('region', { name: 'Skill details' });
    await expect(nativeDetails.getByText('# Native TDD workflow', { exact: false })).toBeVisible();
    await expect(nativeDetails.getByText('references/checklist.md')).toBeVisible();
    await expect(nativeDetails.getByText('END OF COMPLETE NATIVE SKILL')).toBeAttached();
    const detailMetrics = await detailsColumn.evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(detailMetrics.scrollHeight).toBeGreaterThan(detailMetrics.clientHeight);
    await detailsColumn.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect(await detailsColumn.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    await nativeDetails.getByRole('combobox', { name: 'Native skill setting scope' }).click();
    await page.getByRole('option', { name: 'This workspace' }).click();
    await nativeTddRow.getByRole('switch', { name: 'Turn off tdd from Codex' }).click();
    await expect(
      nativeTddRow.getByRole('switch', { name: 'Turn on tdd from Codex' })
    ).toBeVisible();
    await nativeDetails.getByRole('button', { name: 'Use everywhere setting for tdd' }).click();
    await expect(
      nativeTddRow.getByRole('switch', { name: 'Turn off tdd from Codex' })
    ).toBeVisible();

    await search.fill('');
    await capabilities.getByRole('button', { name: 'Import skill folder' }).click();
    await expect(capabilities.getByRole('region', { name: 'Import skill' })).toBeVisible();
    await installOpenDialogQueue(electronApp, [[skillDirectory]]);
    try {
      await capabilities.getByRole('button', { name: 'Choose folder…' }).click();
      await expect
        .poll(() => readOpenDialogCalls(electronApp))
        .toEqual([
          expect.objectContaining({
            title: 'Import skill folder',
            properties: expect.arrayContaining(['openDirectory']),
            returnedPaths: [skillDirectory],
          }),
        ]);
    } finally {
      await restoreOpenDialog(electronApp);
    }
    await search.fill('imported-primer');
    const importedRow = inventory.locator('li').filter({ hasText: 'imported-primer-audit' });
    await expect(importedRow).toContainText('DNAForge · Local', { timeout: 20_000 });
    await expect(
      importedRow.getByRole('switch', {
        name: 'Turn off imported-primer-audit from DNAForge',
      })
    ).toBeVisible();
    await importedRow.getByRole('button', { name: 'View imported-primer-audit' }).click();
    const importedDetails = capabilities.getByRole('region', { name: 'Skill details' });
    await expect(importedDetails).toContainText(
      'Apply the imported primer checklist before recommending an order.'
    );
    await expect(importedDetails.getByText('references/checklist.md')).toBeVisible();

    await search.fill('');
    await capabilities.getByRole('button', { name: 'New skill' }).click();
    const editor = capabilities.getByRole('region', { name: 'Skill editor' });
    await editor.getByRole('textbox', { name: 'Name' }).fill('manual-primer-review');
    await editor
      .getByRole('textbox', { name: 'Use when' })
      .fill('Review primers before they are ordered.');
    await editor
      .getByRole('textbox', { name: 'Instructions' })
      .fill('Check specificity, melting temperature, and product size.');
    await editor.getByRole('button', { name: 'Create skill' }).click();
    await search.fill('manual-primer');
    const manualRow = inventory.locator('li').filter({ hasText: 'manual-primer-review' });
    await expect(manualRow).toBeVisible();
    await manualRow.getByRole('button', { name: 'View manual-primer-review' }).click();
    await expect(capabilities.getByRole('region', { name: 'Skill details' })).toContainText(
      'Check specificity, melting temperature, and product size.'
    );
    await capabilities.getByRole('button', { name: 'Remove skill manual-primer-review' }).click();
    await capabilities
      .getByRole('button', { name: 'Confirm remove skill manual-primer-review' })
      .click();
    await expect(manualRow).toHaveCount(0);

    await search.fill('');
    await capabilities.getByRole('button', { name: 'Available skills' }).click();
    const catalogRow = inventory.locator('li').filter({ hasText: 'crispr-guide-audit' });
    await expect(catalogRow).toContainText('DNAForge E2E · Fixture Biology', {
      timeout: 30_000,
    });
    await expect(catalogRow.getByRole('button', { name: 'Add crispr-guide-audit' })).toBeVisible();
    await catalogRow.getByRole('button', { name: 'View crispr-guide-audit' }).click();
    const catalogDetails = capabilities.getByRole('region', { name: 'Skill details' });
    await expect(catalogDetails).toContainText(
      'Apply the catalog CRISPR guide audit before answering.'
    );
    await expect(catalogDetails).toContainText('DNAForge E2E · Fixture Biology');
    await expect(catalogDetails).toContainText('1.4.0');
    await expect(catalogDetails).toContainText('CC-BY-NC-SA-4.0');
    await expect(catalogDetails).toContainText('bbbbbbbbbbbb');
    await expect(
      catalogDetails.getByText('references/checklist.md', { exact: true })
    ).toBeVisible();
    await expect(catalogDetails.getByText('scripts/check.sh', { exact: true })).toBeVisible();
    await page
      .screenshot({
        path: testInfo.outputPath('unified-skill-browser.png'),
        fullPage: false,
        timeout: 5_000,
      })
      .catch(() => undefined);
    await catalogDetails.getByRole('button', { name: 'Install crispr-guide-audit' }).click();

    await capabilities.getByRole('button', { name: 'Installed skills' }).click();
    await search.fill('crispr-guide-audit');
    const installedCatalogRow = inventory.locator('li').filter({ hasText: 'crispr-guide-audit' });
    await expect(installedCatalogRow).toContainText('DNAForge E2E · Fixture Biology', {
      timeout: 20_000,
    });
    await installedCatalogRow
      .getByRole('switch', { name: 'Turn off crispr-guide-audit from DNAForge' })
      .click();
    await expect(
      installedCatalogRow.getByRole('switch', {
        name: 'Turn on crispr-guide-audit from DNAForge',
      })
    ).toBeVisible();
    await installedCatalogRow
      .getByRole('switch', { name: 'Turn on crispr-guide-audit from DNAForge' })
      .click();

    const catalogInstall = await page.evaluate(
      async () =>
        (
          await window.electronAPI.agentCapabilities.listManaged({
            workspacePath: null,
            conversationId: null,
          })
        ).skills.find((skill) => skill.name === 'crispr-guide-audit') ?? null
    );
    expect(catalogInstall).toMatchObject({
      origin: 'catalog',
      source: {
        packId: 'fixture-biology',
        revision: 'b'.repeat(40),
        version: '1.4.0',
        license: 'MIT',
      },
      contentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(catalogInstall).not.toBeNull();
    expect(existsSync(join(catalogInstall!.directoryPath, 'references', 'checklist.md'))).toBe(
      true
    );
    expect(existsSync(join(catalogInstall!.directoryPath, 'scripts', 'check.sh'))).toBe(true);

    await search.fill('imported-primer');
    const skillSearch = await callToolThroughMcp(page, 'search_skills', {
      query: 'primer ordering CRISPR guide audit',
      provider: 'codex-sdk',
      limit: 8,
    });
    expect(skillSearch.status, JSON.stringify(skillSearch.body)).toBe(200);
    expect(skillSearch.body).toMatchObject({ ok: true, status: 'completed' });
    const serializedSkillSearch = JSON.stringify(skillSearch.body.result);
    expect(serializedSkillSearch).toContain('imported-primer-audit');
    expect(serializedSkillSearch).toContain('skill://all/imported-primer-audit/SKILL.md');
    expect(serializedSkillSearch).toContain('crispr-guide-audit');
    expect(serializedSkillSearch).toContain('DNAForge E2E · Fixture Biology');
    expect(serializedSkillSearch).toContain('skill://all/crispr-guide-audit/SKILL.md');
    expect(serializedSkillSearch).not.toContain(
      'Apply the imported primer checklist before recommending an order.'
    );
    expect(serializedSkillSearch).not.toContain(skillDirectory);
    expect(serializedSkillSearch).not.toContain(catalogInstall!.directoryPath);

    const approvedImportedLocator = effectiveMatches(skillSearch).find((match) =>
      match.locator.includes('/imported-primer-audit/SKILL.md')
    )?.locator;
    expect(approvedImportedLocator).toBeTruthy();
    const enabledSkillRead = await readPortableSkillThroughMcp(page, approvedImportedLocator!);
    expect(enabledSkillRead.status, JSON.stringify(enabledSkillRead.body)).toBe(200);
    expect(enabledSkillRead.body).toMatchObject({ ok: true, status: 'completed' });
    expect(JSON.stringify(enabledSkillRead.body.result)).toContain(
      'Apply the imported primer checklist before recommending an order.'
    );

    await openChat(page);
    await selectCodex(page);
    const modelPicker = page.getByTestId('chat-cli-model-select');
    await expect(modelPicker).toContainText('GPT-6 Astra', { timeout: 30_000 });
    await modelPicker.click();
    await expect(page.getByTestId('chat-cli-model-select-menu').getByRole('option')).toHaveCount(9);
    await expect(
      page.getByTestId('chat-cli-model-select-option-__refresh_cli_models__')
    ).toBeVisible();
    await page.getByTestId('chat-cli-model-select-option-gpt-5.5').click();
    await page.getByTestId('chat-cli-effort-select').click();
    await page.getByTestId('chat-cli-effort-select-option-xhigh').click();
    await page.getByTestId('ai-input').fill('Review these primers before ordering.');
    await page.getByTestId('ai-input').press('Enter');
    await expect(page.getByTestId('assistant-message').last()).toContainText(PROVIDER_ANSWER, {
      timeout: 60_000,
    });
    await expect.poll(() => chatTurnInvocations(), { timeout: 10_000 }).toHaveLength(1);
    const invocation = chatTurnInvocations()[0]!;
    expect(invocation).toMatchObject({ model: 'gpt-5.5', effort: 'xhigh' });
    expect(invocation.developerInstructions).toContain('search_skills');
    expect(invocation.developerInstructions).toContain(
      'their names and bodies are not included in this prompt'
    );
    expect(invocation.developerInstructions).not.toContain('imported-primer-audit');
    expect(invocation.developerInstructions).not.toContain('crispr-guide-audit');
    expect(invocation.developerInstructions).not.toContain(
      'Apply the imported primer-ordering checklist.'
    );
    expect(invocation.developerInstructions).not.toContain(
      'Audit CRISPR guide candidates before ordering.'
    );
    expect(invocation.developerInstructions).not.toContain(
      'Apply the imported primer checklist before recommending an order.'
    );
    expect(invocation.developerInstructions.startsWith(DNAFORGE_CLI_SYSTEM_PROMPT)).toBe(true);
    expect(
      invocation.developerInstructions.slice(DNAFORGE_CLI_SYSTEM_PROMPT.length).length
    ).toBeLessThan(12_000);

    await openSettings(page);
    const refreshedCapabilities = page.getByTestId('settings-ai-agent-capabilities');
    const refreshedSearch = refreshedCapabilities.getByRole('searchbox', {
      name: 'Search skills',
    });
    await refreshedSearch.fill('imported-primer');
    await refreshedCapabilities
      .getByRole('switch', { name: 'Turn off imported-primer-audit from DNAForge' })
      .click();
    await expect(
      refreshedCapabilities.getByRole('switch', {
        name: 'Turn on imported-primer-audit from DNAForge',
      })
    ).toBeVisible();

    const disabledSkillRead = await readPortableSkillThroughMcp(
      page,
      'skill://imported-primer-audit/SKILL.md'
    );
    expect(disabledSkillRead.status, JSON.stringify(disabledSkillRead.body)).toBe(200);
    expect(disabledSkillRead.body).toMatchObject({ ok: false, status: 'failed' });
    expect(JSON.stringify(disabledSkillRead.body)).toContain(
      'That portable skill is not available or is disabled'
    );
    const disabledSkillSearch = await callToolThroughMcp(page, 'search_skills', {
      query: 'primer ordering',
      provider: 'codex-sdk',
    });
    expect(disabledSkillSearch.status, JSON.stringify(disabledSkillSearch.body)).toBe(200);
    expect(disabledSkillSearch.body).toMatchObject({ ok: true, status: 'completed' });
    expect(JSON.stringify(disabledSkillSearch.body.result)).not.toContain('imported-primer-audit');

    await openChat(page);
    await selectCodex(page);
    await page.getByTestId('ai-input').fill('Review these primers again.');
    await page.getByTestId('ai-input').press('Enter');
    await expect.poll(() => chatTurnInvocations(), { timeout: 60_000 }).toHaveLength(2);
    expect(chatTurnInvocations()[1]!.developerInstructions).not.toContain('imported-primer-audit');
    const imported = await s1Event('import', 'mutation', 'manifest_committed', s1After);
    expect(imported.properties).toMatchObject({
      skills_source: 'local',
      skills_installed: 'installed',
      skills_authority: 'committed_domain_receipt',
    });
    await s1Event('inherit', 'mutation', 'manifest_committed', s1After);
    await s1Event('instruction_load', 'instruction', 'instruction_returned', s1After);
    await s1Event('instruction_load', 'instruction', 'instruction_refused', s1After);
    const current = await page.evaluate(
      (root) =>
        window.electronAPI.agentCapabilities.listManaged({
          workspacePath: root,
          conversationId: null,
        }),
      workspace.dir
    );

    s1Privacy(s1After, s1TrafficAfter, [
      ...s1PrivateValues(current.skills),
      ...s1PrivateValues([catalogInstall]),
      workspace.dir,
      skillDirectory,
      codex.codexHomeDirectory,
      'manual-primer-review',
      'Review these primers before ordering.',
      'Review these primers again.',
      'Apply the imported primer checklist before recommending an order.',
    ]);
  });

  test('keeps consent-off skill mutation and restart persistence independent of optional telemetry', async ({
    page,
    electronApp,
    relaunchElectron,
  }) => {
    test.setTimeout(120_000);
    await s1Enable(page);
    const after = s1Collector.cursor();
    const trafficAfter = s1Collector.trafficCursor();
    await page.evaluate(() =>
      (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<boolean> } }
      ).__test.setAnalyticsConsent(false)
    );
    const offNotBefore = await page.evaluate(() => Date.now());
    const saved = await page.evaluate(async () => {
      const api = window.electronAPI.agentCapabilities;
      const result = await api.saveSkill({
        name: 'consent-off-fixture-audit',
        description: 'Synthetic consent-off acceptance.',
        instructions: 'CONSENT OFF PRIVATE FIXTURE BODY',
        provider: 'all',
        scope: 'global',
        workspacePath: null,
        enabled: false,
      });
      if (!result.ok) throw new Error(result.error);
      return (await api.listManaged({ workspacePath: null, conversationId: null })).skills.find(
        (row) => row.name === 'consent-off-fixture-audit'
      )!;
    });
    expect(saved).toMatchObject({
      enabled: false,
      instructions: 'CONSENT OFF PRIVATE FIXTURE BODY',
    });
    expect(readFileSync(join(saved.directoryPath, 'SKILL.md'), 'utf8')).toContain(
      saved.instructions
    );
    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    const manifest = JSON.parse(
      readFileSync(join(userData, 'agent-capabilities', 'extensions.json'), 'utf8')
    ) as { skillOperationReceipt?: unknown };
    expect(manifest).not.toHaveProperty('skillOperationReceipt');
    const offNotAfter = await page.evaluate(() => Date.now());
    page = await relaunchElectron();
    const reopened = await page.evaluate(
      (id) =>
        window.electronAPI.agentCapabilities
          .listManaged({ workspacePath: null, conversationId: null })
          .then((state) => state.skills.find((row) => row.id === id)),
      saved.id
    );
    expect(reopened).toEqual(saved);
    expect(readFileSync(join(saved.directoryPath, 'SKILL.md'), 'utf8')).toContain(
      saved.instructions
    );
    await s1Enable(page);
    expect(
      s1Collector
        .eventsSince(after)
        .filter(
          (row) =>
            row.event === 'skill_operation_observed' &&
            typeof row.properties?.occurred_at_ms === 'number' &&
            row.properties.occurred_at_ms >= offNotBefore &&
            row.properties.occurred_at_ms <= offNotAfter
        )
    ).toEqual([]);
    s1Privacy(after, trafficAfter, s1PrivateValues([saved, reopened]));
  });

  test('forks a conversation and continues only the fork after restart', async ({
    page,
    relaunchElectron,
  }) => {
    test.setTimeout(150_000);
    const startingInvocationCount = chatTurnInvocations().length;
    await openChat(page);
    await selectCodex(page);

    const input = page.getByTestId('ai-input');
    await input.fill('Start a conversation to fork.');
    await input.press('Enter');
    await expect(page.getByTestId('assistant-message').last()).toContainText(PROVIDER_ANSWER, {
      timeout: 60_000,
    });
    await expect
      .poll(() => chatTurnInvocations().length, { timeout: 10_000 })
      .toBe(startingInvocationCount + 1);
    const parentConversationId = await page.evaluate(
      () =>
        (
          window as unknown as {
            __chatStore: { getState(): { currentConversationId: string } };
          }
        ).__chatStore.getState().currentConversationId
    );

    if (
      !(await page
        .getByTestId('ai-history-panel')
        .isVisible()
        .catch(() => false))
    ) {
      await page.getByTestId('ai-history-button').click();
    }
    const parentRow = page.locator(
      `[data-testid="conversation-item"][data-conversation-id="${parentConversationId}"]`
    );
    await expect(parentRow).toBeVisible();
    await parentRow.getByTestId('ai-fork-conversation-button').click({ force: true });
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            window.electronAPI.db.select<
              Array<{ conversation_id: string; parent_conversation_id: string; relation: string }>
            >(
              `SELECT conversation_id, parent_conversation_id, relation
                 FROM conversation_lineage
                ORDER BY created_at DESC LIMIT 1`
            )
          ),
        { timeout: 20_000 }
      )
      .toEqual([expect.objectContaining({ relation: 'fork' })]);

    const [lineage] = await page.evaluate(async () =>
      window.electronAPI.db.select<
        Array<{ conversation_id: string; parent_conversation_id: string }>
      >(
        `SELECT conversation_id, parent_conversation_id
           FROM conversation_lineage
          ORDER BY created_at DESC LIMIT 1`
      )
    );
    expect(lineage).toMatchObject({ parent_conversation_id: parentConversationId });

    const restarted = await relaunchElectron();
    await openChat(restarted);
    await expect
      .poll(
        () =>
          restarted.evaluate(
            () =>
              (
                window as unknown as {
                  __chatStore: { getState(): { currentConversationId: string } };
                }
              ).__chatStore.getState().currentConversationId
          ),
        { timeout: 20_000 }
      )
      .toBe(lineage!.conversation_id);
    const [forkRow] = await restarted.evaluate(
      async (conversationId) =>
        window.electronAPI.db.select<Array<{ title: string }>>(
          `SELECT title FROM conversations WHERE id = ?`,
          [conversationId]
        ),
      lineage!.conversation_id
    );
    expect(forkRow?.title).toMatch(/ \(fork\)$/);
    await expect(
      restarted.getByText('Start a conversation to fork.', { exact: true }).first()
    ).toBeVisible();
    await selectCodex(restarted);

    const restartedInput = restarted.getByTestId('ai-input');
    await restartedInput.fill('Continue only in the fork after restart.');
    await restartedInput.press('Enter');
    await expect
      .poll(() => chatTurnInvocations().length, { timeout: 60_000 })
      .toBe(startingInvocationCount + 2);
    expect(chatTurnInvocations().at(-1)).toMatchObject({ threadMethod: 'thread/start' });
  });
});
