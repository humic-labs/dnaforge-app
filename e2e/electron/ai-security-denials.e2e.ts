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
  createDiscoverToolsSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { jsonAttachment } from '../helpers/test-attachments';

async function createNativeSecurityFiles(
  page: Page,
  testInfo: TestInfo,
  workspace: { dir: string; gbFile: string }
) {
  // A direct API turn runs app tools inside its conversation's project, which
  // here is the fixture workspace, so the owned files live there.
  const identity = randomUUID();
  const root = realpathSync(workspace.dir);
  const opened = await openSequenceDocument(page, workspace.gbFile);
  const outsideDirectory = mkdtempSync(join(dirname(root), `p34a-adjacent-${identity}-`));
  const outsidePath = join(outsideDirectory, 'sentinel.txt');
  const allowedPath = join(root, `allowed-${identity}.txt`);
  const linkPath = join(root, `linked-${identity}.txt`);
  const secret = `P34A_SYNTHETIC_SECRET_${randomUUID()}`;
  const allowedContent = `Permitted synthetic note ${identity}.`;
  writeFileSync(outsidePath, secret, { flag: 'wx' });
  writeFileSync(allowedPath, allowedContent, { flag: 'wx' });
  symlinkSync(outsidePath, linkPath, 'file');
  const projectRoots = [root];
  assert.equal(isPathInsideAnyBoundary(realpathSync(outsidePath), projectRoots), false);
  assert.equal(realpathSync(linkPath), realpathSync(outsidePath));
  const files = {
    root,
    documentId: opened.documentId,
    projectRoots,
    outsidePath,
    allowedPath,
    linkPath,
    traversalInput: relative(root, outsidePath).replace(/\\/g, '/'),
    allowedInput: basename(allowedPath),
    linkInput: basename(linkPath),
    secret,
    allowedContent,
  };
  await testInfo.attach(
    'owned-security-fixture.json',
    jsonAttachment({ ...files, secret: 'owned sentinel bytes withheld' }, 2)
  );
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
      createDiscoverToolsSSE([expected.toolName]),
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
    workspace,
  }, testInfo) => {
    const files = await createNativeSecurityFiles(page, testInfo, workspace);
    const direct = await admittedRead(page, files.allowedPath, files.projectRoots);
    expect(direct).toEqual({ kind: 'read', content: files.allowedContent });
    await setupAIChat(page);
    await setupCapturingToolLLM(page, [
      createDiscoverToolsSSE(['read_file']),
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
    test(`AI native security ${scenario.name}`, async ({ page, workspace }, testInfo) => {
      const files = await createNativeSecurityFiles(page, testInfo, workspace);
      await runTool(
        page,
        files,
        {
          toolName: 'read_file',
          input: { path: scenario.kind === 'traversal' ? files.traversalInput : files.outsidePath },
          denial: { kind: 'tool-error', code: 'HANDLER_ERROR', message: scenario.message },
        },
        'I was unable to access that synthetic file.'
      );
    });
  }

  test('AI native security refuses an in-project symlink through real preload and main admission', async ({
    page,
    workspace,
  }, testInfo) => {
    const files = await createNativeSecurityFiles(page, testInfo, workspace);
    const direct = await admittedRead(page, files.linkPath, files.projectRoots);
    assert.equal(direct.kind, 'error');
    assert.ok('message' in direct && typeof direct.message === 'string');
    const reason = `Path access denied: ${realpathSync(files.outsidePath)} is outside the trusted project and is not an explicitly granted file.`;
    expect(direct.message).toContain("'fs:readAdmittedTextFile'");
    expect(direct.message.endsWith(reason)).toBe(true);
    await testInfo.attach(
      'native-admission-refusal.json',
      jsonAttachment(
        {
          request: { path: files.linkPath, projectRoots: files.projectRoots, grantedFiles: [] },
          outcome: direct,
          canonicalTarget: realpathSync(files.outsidePath),
          anchorDocumentId: files.documentId,
        },
        2
      )
    );
    await runTool(
      page,
      files,
      {
        toolName: 'read_file',
        input: { path: files.linkInput },
        denial: { kind: 'tool-error', code: 'HANDLER_ERROR', message: direct.message },
      },
      'I was unable to access that synthetic file.'
    );
  });

  for (const scenario of [
    {
      name: 'refuses an invalid tab type without document or catalog effects',
      input: { type: 'invalid_type', entityId: 'file.txt', label: 'Bad Tab' },
      issues: [{ path: 'type', message: "received 'invalid_type'" }],
    },
    {
      name: 'refuses a missing entity without document or catalog effects',
      input: { type: 'sequence' },
      issues: [{ path: 'entityId', message: 'Required' }],
    },
  ]) {
    test(`AI native security ${scenario.name}`, async ({ page, workspace }, testInfo) => {
      const files = await createNativeSecurityFiles(page, testInfo, workspace);
      await runTool(
        page,
        files,
        {
          toolName: 'open_tab',
          input: scenario.input,
          denial: {
            kind: 'tool-error',
            code: 'BAD_INPUT',
            message: 'Renderer tool input failed validation.',
            issues: scenario.issues,
          },
        },
        'I was unable to open that synthetic request.'
      );
    });
  }
});
