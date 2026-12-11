import '../../test/fixtures/database-electron';
import { basename } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  packageRoot,
  turn,
  withRetainedImport,
  type RetainedImportContext,
} from '../__tests__/retained-import';
import { verifyWorkspaceSyncBlob } from '../workspace-sync-blob-cache';

type Capture = typeof import('../workspace-sync-blob-cache').captureWorkspaceSyncBlob;
type CaptureHook = (source: string, delegate: () => ReturnType<Capture>) => ReturnType<Capture>;
const captureControl = vi.hoisted(() => {
  let hook: CaptureHook | undefined;
  return {
    set(next: CaptureHook | undefined) {
      hook = next;
    },
    invoke(source: string, delegate: () => ReturnType<Capture>) {
      return hook ? hook(source, delegate) : delegate();
    },
  };
});
vi.mock('../workspace-sync-blob-cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-sync-blob-cache')>();
  return {
    ...actual,
    captureWorkspaceSyncBlob: (...args: Parameters<Capture>) =>
      captureControl.invoke(args[0], () => actual.captureWorkspaceSyncBlob(...args)),
  };
});
const packageName = (source: string) => basename(packageRoot(source));
const isMarker = (source: string) => basename(source) === 'plasmid.json';

function fixture(ids: string[], run: (context: RetainedImportContext) => Promise<void>) {
  return withRetainedImport(
    'import-retained-packages-',
    ids.map((id, index) => ({ id, copies: index + 1 })),
    run,
    () => captureControl.set(undefined)
  );
}

async function observed(condition: () => boolean, message: string) {
  await vi.waitFor(() => expect(condition(), message).toBe(true));
}

describe('fresh import retained package settlement', () => {
  it('overlaps bounded real captures and retains every required package before return', async () => {
    const ids = Array.from({ length: 6 }, (_, index) => `entity-${index}`);
    await fixture(ids, async (context) => {
      const held = context.gate();
      const entered = new Set<string>();
      let active = 0,
        peak = 0,
        calls = 0;
      captureControl.set(async (source, delegate) => {
        entered.add(packageName(source));
        calls++;
        active++;
        peak = Math.max(peak, active);
        try {
          await held.promise;
          return await delegate();
        } finally {
          active--;
        }
      });
      const operation = context.start();
      await observed(() => entered.size >= 2, 'RETAIN_CAPTURES_DID_NOT_OVERLAP');
      expect(peak).toBeLessThanOrEqual(4);
      expect(operation.finished()).toBe(false);
      expect(context.rows()).toEqual([]);
      held.release();
      const result = await operation.settled;
      expect(result.kind).toBe('fulfilled');
      if (result.kind !== 'fulfilled') throw result.reason;
      const owner = context.db
        .prepare<[string], { id: number }>('SELECT id FROM workspaces WHERE path=?')
        .get(result.value.repoPath);
      expect(owner).toBeDefined();
      const rows = context.rows();
      expect(rows.map((row) => row.entity_id).sort()).toEqual([...ids].sort());
      expect(rows.every((row) => row.workspace_id === owner?.id)).toBe(true);
      expect(calls).toBe(12);
      expect(active).toBe(0);
      expect(peak).toBeLessThanOrEqual(4);
      for (const row of rows) {
        const manifest = JSON.parse(row.manifest_json);
        const files = manifest.members.filter((member: { kind: string }) => member.kind === 'file');
        expect(files).toHaveLength(2);
        for (const file of files)
          await verifyWorkspaceSyncBlob(
            { sha256: file.sha256, sizeBytes: file.sizeBytes },
            { cacheRoot: context.blobRoot }
          );
      }
    });
  });

  it('publishes duplicate entity revisions in discovery order after reversed preparation', async () => {
    await fixture(['same-entity', 'same-entity'], async (context) => {
      const first = context.gate();
      let laterPrepared = false;
      let expected: string[] = [];
      captureControl.set(async (source, delegate) => {
        expected = (await context.orderedRoots(source)).map((path) => basename(path));
        const name = packageName(source);
        if (name === expected[0]) await first.promise;
        const identity = await delegate();
        if (name === expected[1] && !isMarker(source)) laterPrepared = true;
        return identity;
      });
      const operation = context.start();
      await observed(() => laterPrepared, 'LATER_PACKAGE_PREPARATION_DID_NOT_OVERLAP');
      await turn();
      expect(context.rows()).toEqual([]);
      expect(operation.finished()).toBe(false);
      first.release();
      const result = await operation.settled;
      expect(result.kind).toBe('fulfilled');
      const rows = context.rows();
      expect(rows.map((row) => basename(row.source_path))).toEqual(expected);
      expect(rows.map((row) => row.entity_id)).toEqual(['same-entity', 'same-entity']);
      expect(rows[1].created_at).toBeGreaterThan(rows[0].created_at);
    });
  });

  it('drains admitted captures and rejects the original reason without publishing a suffix or next batch', async () => {
    await fixture(
      Array.from({ length: 8 }, (_, index) => `failure-entity-${index}`),
      async (context) => {
        const fail = context.gate(),
          tail = context.gate();
        const admitted = new Set<string>();
        let active = 0,
          failureEntered = false,
          tailEntered = false,
          failureThrown = false;
        let expected: string[] = [];
        captureControl.set(async (source, delegate) => {
          expected = (await context.orderedRoots(source)).map((path) => basename(path));
          const name = packageName(source),
            index = expected.indexOf(name);
          admitted.add(name);
          active++;
          try {
            if (index === 1 && isMarker(source)) {
              failureEntered = true;
              await fail.promise;
              await delegate();
              failureThrown = true;
              throw undefined;
            }
            if (index >= 2) {
              tailEntered = true;
              await tail.promise;
            }
            return await delegate();
          } finally {
            active--;
          }
        });
        const operation = context.start();
        await observed(
          () => failureEntered && tailEntered,
          'FAILURE_HAS_NO_ADMITTED_CAPTURE_TO_DRAIN'
        );
        fail.release();
        await observed(() => failureThrown, 'CONTROLLED_CAPTURE_DID_NOT_REJECT');
        await turn();
        expect(operation.finished(), 'IMPORT_REJECTED_BEFORE_ADMITTED_CAPTURE_DRAIN').toBe(false);
        tail.release();
        const result = await operation.settled;
        expect(result).toEqual({ kind: 'rejected', reason: undefined });
        expect(active).toBe(0);
        expect([...admitted].every((name) => expected.indexOf(name) < 4)).toBe(true);
        expect(context.rows().map((row) => basename(row.source_path))).toEqual([expected[0]]);
        const count = admitted.size;
        await turn();
        expect(admitted.size).toBe(count);
      }
    );
  });
});
