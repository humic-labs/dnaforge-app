// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import type { AppendSequenceEvidenceStateRequest } from '../../apps/desktop/src/shared/sequence-package-evidence';

test('native sequence evidence commands refuse viewers and honor offline promotion', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  const imported = await page.evaluate(
    (targetRoot) =>
      window.electronAPI.workspace.importSequenceFromContent({
        targetRoot,
        relativePath: 'evidence.fna',
        content: '>evidence\nAACC\n',
        collisionPolicy: 'refuse',
      }),
    managed.repoPath
  );
  if (imported.kind !== 'imported')
    throw new Error(`Native evidence fixture import refused: ${JSON.stringify(imported)}`);
  expect(imported.packageRoots).toHaveLength(1);
  const packageRoot = imported.packageRoots[0];
  const markerPath = sequencePackagePaths(packageRoot).metaPath;
  const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const sourcePath = imported.packageProductPaths[0];
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const role = (access: 'viewer' | 'editor') =>
    setWorkspaceSyncRoleFixture(electronApp, { workspaceRoot: managed.repoPath, role: access });
  const snapshot = () => {
    const files: Record<string, string> = {};
    function walk(path: string, prefix: string) {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const relative = `${prefix}${entry.name}`;
        if (entry.isDirectory()) walk(join(path, entry.name), `${relative}/`);
        else
          files[relative] = createHash('sha256')
            .update(readFileSync(join(path, entry.name)))
            .digest('hex');
      }
    }
    walk(packageRoot, '');
    return files;
  };
  const refusals: string[] = [];
  async function admitted<T>(name: string, operation: () => Promise<T>): Promise<T> {
    await role('viewer');
    const before = snapshot();
    await expect(operation()).rejects.toThrow(/This shared project is view only/);
    expect(snapshot()).toEqual(before);
    refusals.push(name);
    await role('editor');
    const value = await operation();
    expect(snapshot()).not.toEqual(before);
    return value;
  }
  const input = {
    workspaceRoot: managed.repoPath,
    packageRoot,
    packageId: marker.id,
    sourcePath,
    sessionId: 'session-one',
    session: {
      name: 'Evidence',
      mode: 'one-per-clone' as const,
      createdAt: '2026-01-01T00:00:00Z',
    },
    runId: 'run-one',
    queries: [{ id: 'query-one', label: 'Read', path: sourcePath }],
  };
  const prepared = await admitted('prepare', () =>
    page.evaluate((input) => window.electronAPI.fs.prepareSequenceEvidenceRun(input), input)
  );
  const base = {
    ...input,
    managedOperationId: 'operation-one',
    inputRevision: `pairwise-session-alignment-v1:sha256:${'a'.repeat(64)}`,
  };
  await admitted('activate', () =>
    page.evaluate((input) => window.electronAPI.fs.activateSequenceEvidenceRun(input), base)
  );
  const completion = {
    ...base,
    result: {
      inputRevision: base.inputRevision,
      referenceRevision: prepared.run.reference.sequenceRevision,
      results: [
        {
          queryId: 'query-one',
          queryRevision: `pairwise-query-v1:sha256:${createHash('sha256').update(JSON.stringify('AACC')).digest('hex')}`,
          alignment: {
            aligned_query: 'AACC',
            aligned_reference: 'AACC',
            identity: 100,
            mutations: [],
            alignment_length: 4,
            gaps: 0,
            matches: 4,
            mismatches: 0,
            query_length: 4,
            reference_length: 4,
          },
        },
      ],
    },
  };
  await admitted('complete', () =>
    page.evaluate((input) => window.electronAPI.fs.completeSequenceEvidenceRun(input), completion)
  );
  const state: AppendSequenceEvidenceStateRequest = {
    ...base,
    stateId: 'state-one',
    classifier: 'mutation-impact-v1',
    session: { ...input.session, archived: false },
    tracks: [
      {
        queryId: 'query-one',
        label: 'Read',
        alignment: {
          alignedReference: 'AACC',
          alignedQuery: 'AACC',
          identity: 100,
          coverageStart: 0,
          coverageEnd: 4,
          algorithm: 'auto',
        },
        mutations: [],
        status: 'pass',
        alignedAt: '2026-01-01T00:00:00Z',
      },
    ],
  };
  await admitted('review', () =>
    page.evaluate((input) => window.electronAPI.fs.appendSequenceEvidenceState(input), state)
  );
  await page.evaluate((input) => window.electronAPI.fs.prepareSequenceEvidenceRun(input), {
    ...input,
    runId: 'run-two',
  });
  await admitted('cancel', () =>
    page.evaluate((input) => window.electronAPI.fs.failSequenceEvidenceRun(input), {
      ...base,
      runId: 'run-two',
      status: 'canceled' as const,
    })
  );
  expect(
    parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).evidenceRuns?.map(
      (run) => run.status
    )
  ).toEqual(['completed', 'canceled']);
  await info.attach(
    'sequence-evidence-permissions',
    jsonAttachment({
      refusals,
      scope:
        'synthetic persisted role; actual native IPC and package publishers; prepared deterministic evidence, no alignment/model execution or Cloud/release claim',
    })
  );
});
