import { beforeEach, expect, it, vi } from 'vitest';
import type { ToolExecutionOptions } from 'ai';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { createCheckSangerClonesTool } from './check-sanger-clones';

const { discover, execute } = vi.hoisted(() => ({ discover: vi.fn(), execute: vi.fn() }));
vi.mock('../../alignment-manager/public/check-sanger-clones', async () => ({
  cloneCheckResultSchema: (await import('zod')).z.object({}),
  discoverCloneCheckInputs: discover,
  executeCloneCheck: execute,
}));
const folders = [{ path: '/project', name: 'Project' }] as WorkspaceFolder[];
const run = (mode?: 'inspect-matches') =>
  createCheckSangerClonesTool(folders).execute!({ inputPaths: ['/project/reads'], mode }, {
    toolCallId: 'check',
    messages: [],
  } as ToolExecutionOptions);
const reads = ['a', 'b', 'c'].map((name, i) => ({
  readPath: '/project/' + name + '.ab1',
  sampleName: i < 2 ? 'Clone 6' : undefined,
}));
const group = { referencePath: '/project/ref.gb', reads };
beforeEach(() => {
  vi.resetAllMocks();
});

it('returns ambiguous reads for clarification without creating a result for them', async () => {
  const unresolved = [{ readPath: '/project/a.ab1', status: 'ambiguous', candidates: [] }];
  discover.mockResolvedValue({ groups: [], unresolved, skippedReferences: [] });
  expect(await run()).toMatchObject({ ok: true, results: [], unresolved });
  expect(execute).not.toHaveBeenCalled();
});

it('checks the supported reads and groups repeated recorded sample names within their reference', async () => {
  discover.mockResolvedValue({ groups: [group], unresolved: [], skippedReferences: [] });
  execute.mockResolvedValue({ view: { documentId: 'v', path: '/project/result', tabId: 'tab' } });
  expect(await run()).toMatchObject({ ok: true, results: [{ view: { documentId: 'v' } }] });
  const options = execute.mock.calls[0][0];
  expect(options.referencePath).toBe(group.referencePath);
  expect(options.reads[0].sample).toMatchObject({ label: 'Clone 6' });
  expect(options.reads[0].sample).toEqual(options.reads[1].sample);
  expect(options.reads[2].sample).toBeUndefined();
});

it('returns candidate evidence without creating a session when asked just to inspect', async () => {
  const evidence = { referencePath: group.referencePath, matchedBases: 125, strand: 'reverse' };
  discover.mockResolvedValue({
    groups: [
      { referencePath: group.referencePath, reads: [{ readPath: reads[0].readPath, evidence }] },
    ],
    unresolved: [],
  });
  expect(await run('inspect-matches')).toMatchObject({
    ok: true,
    matches: [{ readPath: reads[0].readPath, evidence }],
    results: [],
  });
  expect(execute).not.toHaveBeenCalled();
});
