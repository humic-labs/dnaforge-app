import { execFile } from 'node:child_process';
import { relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';

export async function verifyManagedJobResult(
  readJob: (command: 'get' | 'result') => Promise<{
    state?: string;
    error?: unknown;
    status?: string;
    result?: { features: unknown[] };
  }>,
  operation: { id: string },
  evidence: Record<string, unknown>
) {
  evidence.operationId = operation.id;
  expect(operation).toMatchObject({
    origin: 'managed',
    actor_kind: 'human',
    channel: 'managed_cli',
  });
  evidence.submitterExited = true;
  const afterExit = await readJob('get');
  evidence.afterSubmitterExit = afterExit.state;
  expect(['queued', 'running']).toContain(afterExit.state);
  let terminal = afterExit;
  await expect
    .poll(
      async () => {
        terminal = await readJob('get');
        return ['succeeded', 'failed', 'canceled', 'interrupted'].includes(terminal.state ?? '');
      },
      { timeout: 90_000, intervals: [500, 1000, 2000] }
    )
    .toBe(true);
  evidence.terminal = terminal;
  expect(terminal.state, JSON.stringify(terminal.error)).toBe('succeeded');
  const result = await readJob('result');
  expect(result.status).toBe('available');
  const featureCount = result.result?.features.length;
  expect(featureCount).toBeGreaterThan(0);
  evidence.featureCount = featureCount;
  return featureCount;
}

export async function verifyCommittedContents(root: string, path: string, contents: string) {
  const gitPath = relative(root, path).split(sep).join('/');
  const { stdout } = await promisify(execFile)('git', ['-C', root, 'show', `HEAD:${gitPath}`], {
    encoding: 'utf8',
  });
  expect(stdout).toBe(contents);
}

export function verifySaveAction(
  actions: { action: string }[],
  actionId: string,
  actorId: string
) {
  expect(actions.filter(({ action }) => action === 'apply_to_document')).toEqual([
    expect.objectContaining({
      id: actionId,
      actor_kind: 'human',
      actor_id: actorId,
      channel: 'managed_cli',
      outcome: 'document_saved',
    }),
  ]);
}
