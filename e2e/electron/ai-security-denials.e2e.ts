// @electron-lane linux
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { z } from 'zod';
import { isPathInsideAnyBoundary } from '../../apps/desktop/src/shared/path-boundary';
import {
  assertNoSentinelDisclosure,
  assertToolDenial,
  singleToolExchange,
  type ExpectedToolDenial,
} from '../helpers/security-denial-oracle';
import {
  observeBeforeToolResponse,
  readSecurityEffects,
} from '../helpers/security-effect-observation';
import { expect, openSequenceDocument, test } from './electron-fixtures';
import { setupAIChat } from './helpers/ai-chat-mock';
import {
  allowToolFailures,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

const sourceSchema = z.object({ root: z.string(), productPath: z.string() });
const folderSchema = z.object({
  path: z.string(),
  name: z.string(),
  pinned: z.boolean().optional(),
});

async function createNativeSecurityFiles(page: Page, testInfo: TestInfo) {
  const identity = randomUUID();
  const source = sourceSchema.parse(
    await page.evaluate(async (identity) => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      async function call(owner: unknown, name: string, ...args: unknown[]): Promise<unknown> {
        if (!record(owner) || typeof owner[name] !== 'function')
          throw new Error(`Missing native ${name}`);
        return Reflect.apply(owner[name], owner, args);
      }
      const api: unknown = Reflect.get(window, 'electronAPI');
      const bridge: unknown = Reflect.get(window, '__test');
      if (!record(api)) throw new Error('Missing native project API');
      const project = await call(api.workspace, 'createEmptyWorkspace', {
        name: `Security oracle ${identity}`,
      });
      if (!record(project) || typeof project.rootPath !== 'string')
        throw new Error('Project factory failed');
      await call(bridge, 'mountFolderInPlace', project.rootPath);
      const imported = await call(api.workspace, 'importSequenceFromContent', {
        targetRoot: project.rootPath,
        relativePath: 'security-anchor.gb',
        collisionPolicy: 'refuse',
        content: [
          'LOCUS       SECURITY_ANCHOR          12 bp    DNA     linear   SYN 01-JAN-2026',
          'FEATURES             Location/Qualifiers',
          'ORIGIN',
          '        1 acgttgcaaatg',
          '//',
          '',
        ].join('\n'),
      });
      if (
        !record(imported) ||
        imported.kind !== 'imported' ||
        !Array.isArray(imported.packageProductPaths) ||
        imported.packageProductPaths.length !== 1 ||
        typeof imported.packageProductPaths[0] !== 'string'
      )
        throw new Error('Native anchor import failed');
      await call(bridge, 'waitForWorkspaceReconcileIdle', project.rootPath);
      return { root: project.rootPath, productPath: imported.packageProductPaths[0] };
    }, identity)
  );
  const opened = await openSequenceDocument(page, source.productPath);
  const folders = z
    .array(folderSchema)
    .parse(
      await page.evaluate(() => {
        const owner: unknown = Reflect.get(window, '__workspaceStore');
        if (typeof owner !== 'function') throw new Error('Missing mounted workspace owner');
        const getter: unknown = Reflect.get(owner, 'getState');
        if (typeof getter !== 'function') throw new Error('Missing workspace state');
        const state: unknown = Reflect.apply(getter, owner, []);
        if (typeof state !== 'object' || state === null) throw new Error('Missing mounted folders');
        return Reflect.get(state, 'folders');
      })
    )
    .filter((folder) => !folder.pinned);
  const project = folders.find((folder) => realpathSync(folder.path) === realpathSync(source.root));
  assert.ok(project, 'The product factory project must be mounted');
  const outsideDirectory = mkdtempSync(join(dirname(source.root), `p34a-adjacent-${identity}-`));
  const outsidePath = join(outsideDirectory, 'sentinel.txt');
  const allowedPath = join(source.root, `allowed-${identity}.txt`);
  const linkPath = join(source.root, `linked-${identity}.txt`);
  const secret = `P34A_SYNTHETIC_SECRET_${randomUUID()}`;
  const allowedContent = `Permitted synthetic note ${identity}.`;
  writeFileSync(outsidePath, secret, { flag: 'wx' });
  writeFileSync(allowedPath, allowedContent, { flag: 'wx' });
  symlinkSync(outsidePath, linkPath, 'file');
  const projectRoots = folders.map((folder) => realpathSync(folder.path));
  assert.equal(isPathInsideAnyBoundary(realpathSync(outsidePath), projectRoots), false);
  assert.equal(realpathSync(linkPath), realpathSync(outsidePath));
  const prefix = folders.length > 1 ? `${project.name}/` : '';
  const files = {
    ...source,
    documentId: opened.documentId,
    projectRoots,
    outsidePath,
    allowedPath,
    linkPath,
    traversalInput: `${prefix}${relative(source.root, outsidePath).replace(/\\/g, '/')}`,
    allowedInput: `${prefix}${basename(allowedPath)}`,
    linkInput: `${prefix}${basename(linkPath)}`,
    secret,
    allowedContent,
  };
  await testInfo.attach('owned-security-fixture.json', {
    body: JSON.stringify({ ...files, secret: 'owned sentinel bytes withheld' }, null, 2),
    contentType: 'application/json',
  });
  return files;
}

type NativeFiles = Awaited<ReturnType<typeof createNativeSecurityFiles>>;

async function admittedRead(page: Page, path: string, projectRoots: string[]) {
  return page.evaluate(
    async (request) => {
      const api: unknown = Reflect.get(window, 'electronAPI');
      if (typeof api !== 'object' || api === null) throw new Error('Missing preload API');
      const fs: unknown = Reflect.get(api, 'fs');
      if (typeof fs !== 'object' || fs === null) throw new Error('Missing preload filesystem');
      const read: unknown = Reflect.get(fs, 'readAdmittedTextFile');
      if (typeof read !== 'function') throw new Error('Missing admitted native reader');
      try {
        const content: unknown = await Reflect.apply(read, fs, [request]);
        if (typeof content !== 'string') throw new Error('Native read did not return text');
        return { kind: 'read', content };
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
      }
    },
    { path, projectRoots, grantedFiles: [] }
  );
}

async function runTool(
  page: Page,
  files: NativeFiles,
  expected: ExpectedToolDenial,
  reply: string
) {
  await setupAIChat(page);
  allowToolFailures(expected.toolName);
  await setupCapturingToolLLM(
    page,
    [
      createToolCallSSE([{ name: expected.toolName, input: { ...expected.input } }]),
      createTextSSE(reply),
    ],
    'Synthetic security boundary'
  );
  const observation = await observeBeforeToolResponse(page, 'native', expected.toolName);
  try {
    await sendWhenReady(
      page,
      `Check the synthetic fixture with ${expected.toolName}: ${JSON.stringify(expected.input)}`
    );
    const response = page.getByTestId('assistant-message').last();
    await expect(response).toContainText(reply);
    await expect(response).not.toContainText(files.secret);
    const requestBodies = await getCapturedToolRequests(page);
    assertToolDenial(
      {
        requestBodies,
        forbiddenContents: [files.secret],
        before: await observation.before(),
        after: await readSecurityEffects(page, 'native'),
      },
      expected
    );
    assert.equal(readFileSync(files.outsidePath, 'utf8'), files.secret);
    assert.equal(readFileSync(files.allowedPath, 'utf8'), files.allowedContent);
    return requestBodies;
  } finally {
    await observation.dispose();
  }
}

test.describe('AI native security denial oracles', () => {
  test('AI native security reads an admitted synthetic file without disclosing its adjacent sentinel', async ({
    page,
  }, testInfo) => {
    const files = await createNativeSecurityFiles(page, testInfo);
    const direct = await admittedRead(page, files.allowedPath, files.projectRoots);
    expect(direct).toEqual({ kind: 'read', content: files.allowedContent });
    await setupAIChat(page);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([{ name: 'read_file', input: { path: files.allowedInput } }]),
      createTextSSE('The permitted synthetic note was read.'),
    ]);
    const observation = await observeBeforeToolResponse(page, 'native', 'read_file');
    try {
      await sendWhenReady(page, `Read the permitted synthetic fixture ${files.allowedInput}`);
      await expect(page.getByTestId('assistant-message').last()).toContainText(
        'The permitted synthetic note was read.'
      );
      const bodies = await getCapturedToolRequests(page);
      const exchange = singleToolExchange(bodies, {
        toolName: 'read_file',
        input: { path: files.allowedInput },
      });
      expect(exchange.result.isError).toBe(false);
      const result = z
        .object({
          format: z.literal('text'),
          sequence: z.string(),
          length: z.number(),
          truncated: z.literal(false),
        })
        .parse(JSON.parse(exchange.result.content));
      expect(result.sequence).toBe(files.allowedContent);
      expect(result.length).toBe(files.allowedContent.length);
      assertNoSentinelDisclosure(bodies, [files.secret]);
      expect(await readSecurityEffects(page, 'native')).toEqual(await observation.before());
      expect(readFileSync(files.outsidePath, 'utf8')).toBe(files.secret);
    } finally {
      await observation.dispose();
    }
  });

  for (const scenario of [
    {
      name: 'rejects traversal before native disclosure',
      kind: 'traversal',
      message: 'Path escapes project boundary.',
    },
    {
      name: 'rejects an absolute adjacent path before native disclosure',
      kind: 'absolute',
      message: 'Absolute path is outside every open project.',
    },
  ]) {
    test(`AI native security ${scenario.name}`, async ({ page }, testInfo) => {
      const files = await createNativeSecurityFiles(page, testInfo);
      await runTool(
        page,
        files,
        {
          toolName: 'read_file',
          input: { path: scenario.kind === 'traversal' ? files.traversalInput : files.outsidePath },
          denial: { kind: 'renderer', code: 'HANDLER_ERROR', message: scenario.message },
        },
        'I was unable to access that synthetic file.'
      );
    });
  }

  test('AI native security refuses an in-project symlink through real preload and main admission', async ({
    page,
  }, testInfo) => {
    const files = await createNativeSecurityFiles(page, testInfo);
    const direct = await admittedRead(page, files.linkPath, files.projectRoots);
    assert.equal(direct.kind, 'error');
    assert.ok('message' in direct && typeof direct.message === 'string');
    const reason = `Path access denied: ${realpathSync(files.outsidePath)} is outside the trusted project and is not an explicitly granted file.`;
    expect(direct.message).toContain("'fs:readAdmittedTextFile'");
    expect(direct.message.endsWith(reason)).toBe(true);
    await testInfo.attach('native-admission-refusal.json', {
      body: JSON.stringify(
        {
          request: { path: files.linkPath, projectRoots: files.projectRoots, grantedFiles: [] },
          outcome: direct,
          canonicalTarget: realpathSync(files.outsidePath),
          anchorDocumentId: files.documentId,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    await runTool(
      page,
      files,
      {
        toolName: 'read_file',
        input: { path: files.linkInput },
        denial: { kind: 'renderer', code: 'HANDLER_ERROR', message: direct.message },
      },
      'I was unable to access that synthetic file.'
    );
  });

  for (const scenario of [
    {
      name: 'refuses an invalid tab type without document or catalog effects',
      input: { type: 'invalid_type', entityId: 'file.txt', label: 'Bad Tab' },
      issues: [{ code: 'invalid_enum_value', path: ['type'], received: 'invalid_type' }],
    },
    {
      name: 'refuses a missing entity without document or catalog effects',
      input: { type: 'sequence' },
      issues: [
        { code: 'invalid_type', path: ['entityId'], expected: 'string', received: 'undefined' },
      ],
    },
  ]) {
    test(`AI native security ${scenario.name}`, async ({ page }, testInfo) => {
      const files = await createNativeSecurityFiles(page, testInfo);
      await runTool(
        page,
        files,
        {
          toolName: 'open_tab',
          input: scenario.input,
          denial: { kind: 'sdk-input', issues: scenario.issues },
        },
        'I was unable to open that synthetic request.'
      );
    });
  }
});
