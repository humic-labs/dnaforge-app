import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { withSchemaTestWorkspace } from './__tests__/schema-test-workspace';
import { createNativeFileDocuments } from './native-file-documents';

let root: string;
let file: string;
let owner: ReturnType<typeof createNativeFileDocuments>;

withSchemaTestWorkspace('project-lifecycle-migration-', async ({ db, root: directory }) => {
  root = join(directory, 'project');
  file = join(root, 'experiment.txt');
  await mkdir(root);
  await writeFile(file, 'original experiment');
  owner = createNativeFileDocuments({
    db: () => db,
    workspaceRoots: () => [root],
    writableWorkspaceRoots: () => [root],
    profileDirectory: () => join(directory, 'profile'),
  });
});

for (const restart of [false, true]) {
  for (const retained of [false, true]) {
    const name = restart
      ? `repeated recovery start releases an existing lifecycle waiter after ${retained ? 'retained-draft refusal' : 'clean completion'}`
      : `waits for an active recovery transfer before ${retained ? 'refusing a retained draft' : 'allowing project removal'}`;
    it(name, async () => {
      if (restart) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      owner.beginLegacyMigration();
      let completed = false;
      const remove = vi.fn(async () => 'removed from active projects');
      const removal = owner
        .withCleanPaths([root], remove)
        .then(
          (result) => ({ result }),
          (error: Error) => ({ error })
        )
        .finally(() => {
          completed = true;
        });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(completed).toBe(false);
        expect(remove).not.toHaveBeenCalled();
        if (restart) owner.beginLegacyMigration();
        await owner.completeLegacyMigration(retained ? [file] : []);
        if (restart) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          await vi.waitFor(
            () =>
              expect(
                completed,
                'completed transfer must release its existing lifecycle waiter'
              ).toBe(true),
            { timeout: 250, interval: 5 }
          );
        }
        if (retained) {
          await expect(removal).resolves.toMatchObject({
            error: expect.objectContaining({
              message: expect.stringContaining('LEGACY_FILE_DRAFT_MIGRATION_REQUIRED'),
            }),
          });
          expect(remove).not.toHaveBeenCalled();
        } else {
          await expect(removal).resolves.toEqual({ result: 'removed from active projects' });
          expect(remove).toHaveBeenCalledOnce();
        }
        expect(await readFile(file, 'utf8')).toBe('original experiment');
      } finally {
        if (restart) {
          await vi.runOnlyPendingTimersAsync();
          await removal;
          vi.useRealTimers();
        }
        await owner.close();
      }
    });
  }
}

it('a recovery transfer started after completion holds new lifecycle waiters until its own completion', async () => {
  owner.beginLegacyMigration();
  await owner.completeLegacyMigration([]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  owner.beginLegacyMigration();
  let removalStarted = false;
  const removal = owner
    .withCleanPaths([root], async () => {
      removalStarted = true;
      return 'second transfer completed';
    })
    .then(
      (result) => ({ result }),
      (error: Error) => ({ error })
    );
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(removalStarted).toBe(false);
    await owner.completeLegacyMigration([]);
    await expect(removal).resolves.toEqual({ result: 'second transfer completed' });
    expect(removalStarted).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('original experiment');
  } finally {
    await vi.runOnlyPendingTimersAsync();
    await removal;
    vi.useRealTimers();
    await owner.close();
  }
});
