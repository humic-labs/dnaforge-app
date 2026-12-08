import { describe, expect, it, vi } from 'vitest';
import { toUserMessage, withUserMessage } from '@waypoint/user-messages';
import {
  createFileRelocationOwner,
  relocationRefusalMessage,
  type FileRelocationDependencies,
} from './file-relocation-recovery';

describe('file relocation message boundary', () => {
  it.each([
    ['MOVE_EXISTS', 'The destination is occupied. Choose another folder or name.'],
    [
      'RELOCATE_CROSS_WORKSPACE',
      'Move this file inside its owning project. Moving between projects is not supported.',
    ],
    [
      'WORKSPACE_MUTATION_DECLARED_ROOT_MISMATCH',
      'Move this file inside its owning project. Moving between projects is not supported.',
    ],
    [
      'WORKSPACE_SYNC_MUTATION_BUSY',
      'The project is busy. Wait for its update to finish, then try again.',
    ],
    [
      'RELOCATE_SOURCE_MISSING',
      'This file has moved or is missing. Refresh the project before trying again.',
    ],
    [
      'BINDING_CHANGED',
      'The project location has changed. Reopen the owning project before moving this file.',
    ],
    ['RECOVERY', 'Finish the pending project repair before moving this file again.'],
    ['EACCES', 'The file could not be moved. Check write access to its project and destination.'],
    ['UNKNOWN', 'The file could not be moved. Refresh its project and try again.'],
  ])('preserves the bounded %s hint through the toast sanitizer', (code, expected) => {
    const message = relocationRefusalMessage(new Error(`${code}: /private/project/secret.gb`));
    expect(toUserMessage(message, 'operation.failed')).toBe(expected);
    expect(message).not.toContain('/private');
  });

  it.each([
    [
      'with its message payload',
      withUserMessage(
        new Error('An item with that name already exists in that folder.'),
        'file.moveDestinationExists'
      ),
    ],
    [
      'as plain text across the context bridge',
      new Error('An item with that name already exists in that folder.'),
    ],
  ])('refuses an occupied destination that crossed IPC %s', async (_shape, failure) => {
    const { owner, deps, operations } = fixture();
    deps.relocate.mockRejectedValueOnce(failure);
    const outcome = await owner.start(input);
    expect(outcome.status).toBe('refused');
    if (outcome.status !== 'refused') throw new Error('Expected an occupied destination refusal');
    expect(toUserMessage(outcome.message, 'operation.failed')).toBe(
      'The destination is occupied. Choose another folder or name.'
    );
    expect(operations[0].fail).toHaveBeenCalledWith('move_destination_conflict', {
      status: 'blocked',
      outcomeKind: 'validation_refused',
    });
  });

  it('preserves an expired retry hint through the toast sanitizer', async () => {
    const { owner } = fixture();
    const outcome = await owner.retry('expired-operation');
    expect(outcome.status).toBe('refused');
    if (outcome.status !== 'refused') throw new Error('Expected an expired retry refusal');
    expect(toUserMessage(outcome.message, 'operation.failed')).toBe(
      'This move update is no longer pending.'
    );
  });
});

const input = {
  workspaceRoot: '/project',
  oldPath: '/project/a.gb',
  newPath: '/project/notes/a.gb',
  action: 'move' as const,
};
const result = {
  newPath: input.newPath,
  nativeActionId: 'a5f2db52-8273-4e0c-86d9-a59a98b43fca',
  counts: {
    catalog: { updated: 1 },
    indexed: { indexedFilesMoved: 1, staleIndexedFilesMerged: 0, primerBindingsRepointed: 0 },
    lims: { rebasedEntityIds: ['private-record'], workspaceIds: [1] },
  },
  delivery: { status: 'complete' as const },
};
function fixture() {
  const operations: Array<{ complete: ReturnType<typeof vi.fn>; fail: ReturnType<typeof vi.fn> }> =
    [];
  const deps = {
    begin: vi.fn(() => {
      const operation = {
        actionId: crypto.randomUUID(),
        consumed: false,
        complete: vi.fn(() => true),
        fail: vi.fn(() => true),
        cancel: vi.fn(() => true),
      };
      operations.push(operation);
      return operation;
    }),
    mutate: vi.fn(async <T>(_root: string | null, run: (token?: string) => Promise<T>) =>
      run('lease')
    ),
    relocate: vi.fn().mockResolvedValue(result),
    retryNative: vi.fn().mockResolvedValue(result),
    memory: vi.fn().mockResolvedValue(true),
    refresh: vi.fn().mockResolvedValue(undefined),
  } satisfies FileRelocationDependencies;
  return { deps, operations, owner: createFileRelocationOwner(deps) };
}

describe('file relocation settlement owner', () => {
  it('joins repeated gestures and waits for accepted refresh before completion', async () => {
    const { owner, deps, operations } = fixture();
    let release!: () => void;
    deps.refresh.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const first = owner.start(input);
    expect(owner.start(input)).toBe(first);
    await vi.waitFor(() => expect(deps.refresh).toHaveBeenCalledTimes(1));
    expect(operations[0].complete).not.toHaveBeenCalled();
    release();
    await expect(first).resolves.toMatchObject({ status: 'complete' });
    expect(deps.relocate).toHaveBeenCalledTimes(1);
    expect(operations).toHaveLength(1);
  });

  it('retains project-memory failure and joins retry without repeating native relocation', async () => {
    const { owner, deps, operations } = fixture();
    deps.memory.mockRejectedValueOnce(new Error('projection unavailable'));
    await expect(owner.start(input)).resolves.toMatchObject({ status: 'pending' });
    expect(operations[0].fail).not.toHaveBeenCalled();
    expect(operations[0].complete).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'needs_action', valueDelivered: false })
    );
    const entry = owner.getSnapshot()[0];
    let release!: () => void;
    deps.memory.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = () => resolve(true);
        })
    );
    const retry = owner.retry(entry.id);
    expect(owner.retry(entry.id)).toBe(retry);
    await vi.waitFor(() => expect(deps.memory).toHaveBeenCalledTimes(2));
    release();
    await retry;
    expect(deps.memory.mock.calls[0][0].operationId).toBe(deps.memory.mock.calls[1][0].operationId);
    expect(deps.relocate).toHaveBeenCalledTimes(1);
    expect(deps.retryNative).not.toHaveBeenCalled();
    expect(owner.getSnapshot()).toEqual([]);
    expect(operations[1].complete).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'recovered' })
    );
  });

  it('admits a changed owning root separately instead of joining another scope', async () => {
    const { owner, deps } = fixture();
    let release!: (value: typeof result) => void;
    deps.relocate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const original = owner.start(input);
    await vi.waitFor(() => expect(deps.relocate).toHaveBeenCalledOnce());
    deps.mutate.mockRejectedValueOnce(new Error('WORKSPACE_MUTATION_UNKNOWN_WORKSPACE'));
    const changed = owner.start({ ...input, workspaceRoot: '/different-project' });
    try {
      expect(changed).not.toBe(original);
    } finally {
      release(result);
      await Promise.all([original, changed]);
    }
    await expect(changed).resolves.toMatchObject({ status: 'refused' });
    expect(deps.mutate).toHaveBeenCalledTimes(2);
    expect(deps.relocate).toHaveBeenCalledOnce();
    expect(owner.getSnapshot()).toEqual([]);
  });

  it('refresh recovery changes no native or project-memory writes', async () => {
    const { owner, deps } = fixture();
    deps.refresh.mockRejectedValueOnce(new Error('read delivery unavailable'));
    await owner.start(input);
    const entry = owner.getSnapshot()[0];
    expect(entry.stage).toBe('refresh');
    await owner.retry(entry.id);
    expect(deps.relocate).toHaveBeenCalledTimes(1);
    expect(deps.memory).toHaveBeenCalledTimes(1);
    expect(deps.retryNative).not.toHaveBeenCalled();
    expect(deps.refresh).toHaveBeenCalledTimes(2);
  });

  it('native delivery retry resumes the same receipt before project memory and refresh', async () => {
    const { owner, deps } = fixture();
    deps.relocate.mockResolvedValueOnce({
      ...result,
      delivery: { status: 'pending', receiptId: result.nativeActionId, reason: 'journal_pending' },
    });
    await owner.start(input);
    expect(deps.memory).not.toHaveBeenCalled();
    const entry = owner.getSnapshot()[0];
    await owner.retry(entry.id);
    expect(deps.retryNative).toHaveBeenCalledWith({
      receiptId: result.nativeActionId,
      mutationToken: 'lease',
    });
    expect(deps.relocate).toHaveBeenCalledTimes(1);
    expect(deps.memory).toHaveBeenCalledTimes(1);
    expect(owner.getSnapshot()).toEqual([]);
  });

  it('refuses before settlement with a bounded hint and no pending record or scientific egress', async () => {
    const { owner, deps, operations } = fixture();
    deps.relocate.mockRejectedValue(
      new Error('IPC: WORKSPACE_MUTATION_DECLARED_ROOT_MISMATCH /private/specimen.gb')
    );
    await expect(owner.start(input)).resolves.toEqual({
      status: 'refused',
      message:
        'Move this file inside its owning project. Moving between projects is not supported.',
    });
    expect(deps.memory).not.toHaveBeenCalled();
    expect(owner.getSnapshot()).toEqual([]);
    expect(JSON.stringify(operations[0].fail.mock.calls)).not.toContain('/private');
  });
});
