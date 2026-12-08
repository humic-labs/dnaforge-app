import { createHash } from 'node:crypto';
import type { WorkspaceSyncBundle, WorkspaceSyncFile } from '@waypoint/share-bundle';
import { parseWorkspacePath } from '@waypoint/workspace-revisions';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { buildSequencePackageDocument } from '../db/sequence-package';
import {
  groupBundleResources,
  reconcileWithChoices,
  reconcileWorkspaceBundles,
  type ReconcileChoice,
  type ReconcileOutcome,
} from './workspace-sync-reconcile';

function textFile(relativePath: string, text: string): WorkspaceSyncFile {
  const bytes = Buffer.from(text, 'utf8');
  return {
    id: `id:${relativePath}`,
    relativePath,
    name: relativePath.split('/').pop() ?? relativePath,
    kind: relativePath.endsWith('.gb') ? 'genbank' : 'design',
    contentType: 'text/plain',
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    content: text,
  };
}

function makeBundle(files: Record<string, string>): WorkspaceSyncBundle {
  return {
    schemaVersion: 2,
    capturedAt: '2026-09-08T00:00:00.000Z',
    workspace: { id: 'workspace-a', name: 'Project A' },
    files: Object.entries(files).map(([path, text]) => textFile(path, text)),
  } as unknown as WorkspaceSyncBundle;
}

function makeMarker(id: string): string {
  return JSON.stringify(
    buildSequencePackageDocument({
      id,
      name: id,
      product: { file: 'sequence.gb' },
      members: [],
      updatedAt: '2026-10-05T00:00:00.000Z',
    })
  );
}

function makeSeqPkg(id: string, root: string, seqText: string): Record<string, string> {
  return {
    [`${root}/.forge/plasmid.json`]: makeMarker(id),
    [`${root}/sequence.gb`]: seqText,
  };
}

function assertMergedNoDuplicates(outcome: ReconcileOutcome): Record<string, string> {
  expect(outcome.kind).toBe('merged');
  if (outcome.kind !== 'merged') {
    throw new Error(`Expected merged, got ${outcome.kind}`);
  }
  const seen = new Set<string>();
  const map: Record<string, string> = {};
  for (const file of outcome.files) {
    expect(seen.has(file.relativePath)).toBe(false);
    seen.add(file.relativePath);
    map[file.relativePath] = Buffer.from(file.content, 'utf8').toString();
  }
  return map;
}

function findSequenceRootById(files: Record<string, string>, id: string): string | null {
  for (const [path, content] of Object.entries(files)) {
    if (!path.endsWith('/.forge/plasmid.json')) continue;
    const parsed = JSON.parse(content) as { id?: string };
    if (parsed.id === id) return path.slice(0, -'/.forge/plasmid.json'.length);
  }
  return null;
}

const nameSegArb = fc.stringMatching(/^[a-z][a-z0-9_-]{0,6}$/).map((name) =>
  parseWorkspacePath(name).ok ? name : `file-${name}`
);
const authorArb = fc.constantFrom('Alice', 'Bob', 'Carol', 'Dana');
const payloadArb = fc.stringMatching(/^[A-Za-z0-9 _-]{1,16}$/);

describe('workspace-sync-reconcile property invariants', () => {
  it.each(['con', 'aUx', 'NUL', 'com1', 'LPT9'])('refuses a collision at reserved folder %s', (name) => {
    const target = `plasmids/${name}`;
    const base = makeSeqPkg('seq-1', 'plasmids/a', 'LOCUS base');
    const result = reconcileWithChoices(
      {
        workspaceId: 'workspace-a',
        base: makeBundle(base),
        local: makeBundle(makeSeqPkg('seq-1', target, 'LOCUS base')),
        remote: makeBundle({ ...base, [target]: 'LOOSE' }),
        remoteAuthorLabel: 'Alice',
        localAuthorLabel: 'Bob',
      },
      { 'seq:seq-1': 'mine' }
    );
    expect(result).toMatchObject({ kind: 'failed', reason: expect.stringContaining(`Invalid sequence package ${target}:`) });
  });

  it('relocates loose files without ghost keys or byte loss across pure path collisions', () => {
    fc.assert(
      fc.property(
        nameSegArb,
        nameSegArb,
        fc.boolean(),
        fc.constantFrom<'local' | 'remote'>('local', 'remote'),
        fc.constantFrom<'seq' | 'file'>('seq', 'file'),
        fc.constantFrom<ReconcileChoice>('mine', 'theirs', 'both'),
        payloadArb,
        payloadArb,
        authorArb,
        authorArb,
        (
          originName,
          targetNameRaw,
          hasBase,
          pkgSide,
          choiceKeyKind,
          choice,
          seqBody,
          looseBody,
          remoteAuthor,
          localAuthor
        ) => {
          const targetName = targetNameRaw === originName ? `${targetNameRaw}-t` : targetNameRaw;
          const originRoot = `plasmids/${originName}`;
          const targetPath = `plasmids/${targetName}`;
          const seqText = `LOCUS ${seqBody}`;
          const looseText = `LOOSE ${looseBody}`;

          const base = hasBase ? makeBundle(makeSeqPkg('seq-1', originRoot, seqText)) : null;
          const localFiles =
            pkgSide === 'local'
              ? makeSeqPkg('seq-1', targetPath, seqText)
              : {
                  ...(hasBase ? makeSeqPkg('seq-1', originRoot, seqText) : {}),
                  [targetPath]: looseText,
                };
          const remoteFiles =
            pkgSide === 'remote'
              ? makeSeqPkg('seq-1', targetPath, seqText)
              : {
                  ...(hasBase ? makeSeqPkg('seq-1', originRoot, seqText) : {}),
                  [targetPath]: looseText,
                };

          const input = {
            workspaceId: 'workspace-a',
            base,
            local: makeBundle(localFiles),
            remote: makeBundle(remoteFiles),
            remoteAuthorLabel: remoteAuthor,
            localAuthorLabel: localAuthor,
          };

          const choiceKey = choiceKeyKind === 'seq' ? 'seq:seq-1' : `file:${targetPath}`;
          const outcome = reconcileWithChoices(input, { [choiceKey]: choice });

          if (hasBase && pkgSide === 'remote' && choiceKeyKind === 'seq' && choice === 'both') {
            expect(outcome.kind).toBe('failed');
            return;
          }

          const merged = assertMergedNoDuplicates(outcome);
          const seqRoot = findSequenceRootById(merged, 'seq-1');
          expect(seqRoot).not.toBeNull();
          expect(merged[`${seqRoot}/sequence.gb`]).toBe(seqText);

          const looseLocations = Object.entries(merged).filter(
            ([path, text]) => !path.includes('/.forge/') && !path.endsWith('/sequence.gb') && text === looseText
          );
          expect(looseLocations).toHaveLength(1);
          const [loosePath] = looseLocations[0];
          expect(
            loosePath === targetPath || loosePath.startsWith(`${targetPath} (`)
          ).toBe(true);
          expect(seqRoot === targetPath || seqRoot === originRoot || seqRoot!.startsWith(`${targetPath} (`)).toBe(true);
        }
      ),
      { numRuns: 60 }
    );
  });

  it('preserves non-conflicting remote edits when resolving a pure path collision with mine', () => {
    fc.assert(
      fc.property(
        nameSegArb,
        nameSegArb,
        payloadArb,
        payloadArb,
        payloadArb,
        authorArb,
        (originName, targetNameRaw, baseBody, remoteBodyRaw, looseBody, remoteAuthor) => {
          const targetName = targetNameRaw === originName ? `${targetNameRaw}-t` : targetNameRaw;
          const remoteBody = remoteBodyRaw === baseBody ? `${remoteBodyRaw}-edit` : remoteBodyRaw;
          const originRoot = `plasmids/${originName}`;
          const targetPath = `plasmids/${targetName}`;
          const baseText = `LOCUS ${baseBody}`;
          const remoteText = `LOCUS ${remoteBody}`;
          const looseText = `LOOSE ${looseBody}`;

          const outcome = reconcileWithChoices(
            {
              workspaceId: 'workspace-a',
              base: makeBundle(makeSeqPkg('seq-1', originRoot, baseText)),
              local: makeBundle(makeSeqPkg('seq-1', targetPath, baseText)),
              remote: makeBundle({
                ...makeSeqPkg('seq-1', originRoot, remoteText),
                [targetPath]: looseText,
              }),
              remoteAuthorLabel: remoteAuthor,
              localAuthorLabel: 'Bob',
            },
            { 'seq:seq-1': 'mine' }
          );

          const merged = assertMergedNoDuplicates(outcome);
          expect(merged[`${targetPath}/sequence.gb`]).toBe(remoteText);
          expect(
            Object.entries(merged).some(
              ([path, text]) => path.startsWith(`${targetPath} (`) && text === looseText
            )
          ).toBe(true);
        }
      ),
      { numRuns: 40 }
    );
  });

  it('resolves concurrent edit-edit, move-move, and delete-edit self-conflicts alongside path collisions', () => {
    fc.assert(
      fc.property(
        nameSegArb,
        nameSegArb,
        nameSegArb,
        payloadArb,
        payloadArb,
        payloadArb,
        payloadArb,
        fc.constantFrom<'edit-edit' | 'move-move' | 'delete-edit'>(
          'edit-edit',
          'move-move',
          'delete-edit'
        ),
        (originName, targetAraw, targetBraw, baseBody, localBodyRaw, remoteBodyRaw, looseBody, mode) => {
          const targetA = targetAraw === originName ? `${targetAraw}-a` : targetAraw;
          const targetB =
            targetBraw === originName || targetBraw === targetA ? `${targetBraw}-b` : targetBraw;
          const localBody = localBodyRaw === baseBody ? `${localBodyRaw}-loc` : localBodyRaw;
          const remoteBody =
            remoteBodyRaw === baseBody || remoteBodyRaw === localBody
              ? `${remoteBodyRaw}-rem`
              : remoteBodyRaw;

          const originRoot = `plasmids/${originName}`;
          const pathA = `plasmids/${targetA}`;
          const pathB = `plasmids/${targetB}`;
          const baseText = `LOCUS ${baseBody}`;
          const localText = `LOCUS ${localBody}`;
          const remoteText = `LOCUS ${remoteBody}`;
          const remoteLoose = `REMOTE_LOOSE ${looseBody}`;
          const localLoose = `LOCAL_LOOSE ${looseBody}`;

          const base = makeBundle(makeSeqPkg('seq-1', originRoot, baseText));
          let local: WorkspaceSyncBundle;
          let remote: WorkspaceSyncBundle;

          if (mode === 'edit-edit') {
            local = makeBundle(makeSeqPkg('seq-1', pathA, localText));
            remote = makeBundle({
              ...makeSeqPkg('seq-1', originRoot, remoteText),
              [pathA]: remoteLoose,
            });
          } else if (mode === 'move-move') {
            local = makeBundle({
              ...makeSeqPkg('seq-1', pathA, baseText),
              [pathB]: localLoose,
            });
            remote = makeBundle({
              ...makeSeqPkg('seq-1', pathB, baseText),
              [pathA]: remoteLoose,
            });
          } else {
            local = makeBundle(makeSeqPkg('seq-1', pathA, localText));
            remote = makeBundle({ [pathA]: remoteLoose });
          }

          const input = {
            workspaceId: 'workspace-a',
            base,
            local,
            remote,
            remoteAuthorLabel: 'Alice',
            localAuthorLabel: 'Bob',
          };

          const mineMerged = assertMergedNoDuplicates(
            reconcileWithChoices(input, { 'seq:seq-1': 'mine' })
          );
          expect(mineMerged[`${pathA}/sequence.gb`]).toBe(
            mode === 'move-move' ? baseText : localText
          );
          expect(
            Object.entries(mineMerged).some(
              ([path, text]) => path.startsWith(`${pathA} (`) && text === remoteLoose
            )
          ).toBe(true);
          if (mode === 'move-move') {
            expect(mineMerged[pathB]).toBe(localLoose);
          }

          const theirsMerged = assertMergedNoDuplicates(
            reconcileWithChoices(input, { 'seq:seq-1': 'theirs' })
          );
          if (mode === 'edit-edit') {
            expect(theirsMerged[`${originRoot}/sequence.gb`]).toBe(remoteText);
            expect(theirsMerged[pathA]).toBe(remoteLoose);
          } else if (mode === 'move-move') {
            expect(theirsMerged[`${pathB}/sequence.gb`]).toBe(baseText);
            expect(theirsMerged[pathA]).toBe(remoteLoose);
            expect(
              Object.entries(theirsMerged).some(
                ([path, text]) => path.startsWith(`${pathB} (`) && text === localLoose
              )
            ).toBe(true);
          } else {
            expect(findSequenceRootById(theirsMerged, 'seq-1')).toBeNull();
            expect(theirsMerged[pathA]).toBe(remoteLoose);
          }

          expect(reconcileWithChoices(input, { 'seq:seq-1': 'both' }).kind).toBe('failed');
        }
      ),
      { numRuns: 50 }
    );
  });

  it('converges cleanly across generated multi-round local/remote edit, move, add, delete, and reconcile commands', () => {
    interface SideState {
      loose: Map<string, string>;
      seqs: Map<string, { root: string; content: string }>;
    }

    interface SessionModel {
      base: SideState;
      local: SideState;
      remote: SideState;
    }

    interface SessionReal {
      base: WorkspaceSyncBundle | null;
      local: SideState;
      remote: SideState;
    }

    const LOOSE_SLOTS = ['notes/a.txt', 'notes/b.txt', 'plasmids/slot1', 'plasmids/slot2'];
    const SEQ_IDS = ['seq-1', 'seq-2'];
    const SEQ_SLOTS = ['plasmids/slot1', 'plasmids/slot2', 'plasmids/slot3'];

    function sideToRecord(side: SideState): Record<string, string> {
      const files: Record<string, string> = {};
      for (const [id, pkg] of side.seqs) {
        Object.assign(files, makeSeqPkg(id, pkg.root, pkg.content));
      }
      for (const [path, text] of side.loose) {
        files[path] = text;
      }
      return files;
    }

    function recordToSide(record: Record<string, string>): SideState {
      const bundle = makeBundle(record);
      const resources = groupBundleResources(bundle);
      const loose = new Map<string, string>();
      const seqs = new Map<string, { root: string; content: string }>();
      for (const resource of resources.values()) {
        if (resource.kind === 'sequence-package') {
          const id = resource.id.replace(/^seq:/, '');
          const seqFile = resource.files.find((f) => f.relativePath.endsWith('/sequence.gb'));
          seqs.set(id, {
            root: resource.path,
            content: seqFile ? Buffer.from(seqFile.content, 'utf8').toString() : 'LOCUS empty',
          });
        } else if (resource.kind === 'file') {
          const f = resource.files[0];
          if (f) loose.set(resource.path, Buffer.from(f.content, 'utf8').toString());
        }
      }
      return { loose, seqs };
    }

    function pathOccupiedBySeq(side: SideState, path: string, ignoreSeqId?: string): boolean {
      for (const [id, pkg] of side.seqs) {
        if (id === ignoreSeqId) continue;
        if (pkg.root === path || path.startsWith(`${pkg.root}/`) || pkg.root.startsWith(`${path}/`)) {
          return true;
        }
      }
      return false;
    }

    function pathOccupiedByOtherInBase(
      base: SideState,
      path: string,
      ownId: string
    ): boolean {
      if (ownId !== `file:${path}` && base.loose.has(path)) return true;
      for (const [id, pkg] of base.seqs) {
        if (ownId === `seq:${id}`) continue;
        if (pkg.root === path || path.startsWith(`${pkg.root}/`) || pkg.root.startsWith(`${path}/`)) {
          return true;
        }
      }
      return false;
    }

    function cloneSide(side: SideState): SideState {
      return {
        loose: new Map(side.loose),
        seqs: new Map([...side.seqs.entries()].map(([k, v]) => [k, { ...v }])),
      };
    }

    const mutateLooseCmd = (
      side: 'local' | 'remote',
      slot: string,
      op: 'upsert' | 'delete',
      body: string
    ): fc.Command<SessionModel, SessionReal> => ({
      check(m) {
        const target = m[side];
        if (op === 'delete') return target.loose.has(slot);
        return !pathOccupiedBySeq(target, slot);
      },
      run(m, r) {
        for (const target of [m[side], r[side]]) {
          if (op === 'delete') target.loose.delete(slot);
          else target.loose.set(slot, `${side}:${body}`);
        }
      },
      toString: () => `${side}.loose.${op}(${slot})`,
    });

    const mutateSeqCmd = (
      side: 'local' | 'remote',
      seqId: string,
      op: 'edit' | 'move' | 'delete',
      targetSlot: string,
      body: string
    ): fc.Command<SessionModel, SessionReal> => ({
      check(m) {
        const target = m[side];
        const existing = target.seqs.get(seqId);
        if (op === 'delete') return existing !== undefined;
        if (op === 'edit') return existing !== undefined;
        if (!existing || existing.root === targetSlot) return false;
        return (
          !pathOccupiedBySeq(target, targetSlot, seqId) &&
          !target.loose.has(targetSlot) &&
          !pathOccupiedByOtherInBase(m.base, targetSlot, `seq:${seqId}`)
        );
      },
      run(m, r) {
        for (const target of [m[side], r[side]]) {
          if (op === 'delete') {
            target.seqs.delete(seqId);
          } else if (op === 'edit') {
            const cur = target.seqs.get(seqId)!;
            target.seqs.set(seqId, { root: cur.root, content: `LOCUS ${side}_${body}` });
          } else {
            const cur = target.seqs.get(seqId)!;
            target.seqs.set(seqId, { root: targetSlot, content: cur.content });
          }
        }
      },
      toString: () => `${side}.seq.${op}(${seqId},${targetSlot})`,
    });

    const reconcileCmd = (
      preferred: 'mine' | 'theirs'
    ): fc.Command<SessionModel, SessionReal> => ({
      check: () => true,
      run(m, r) {
        const input = {
          workspaceId: 'workspace-a',
          base: r.base,
          local: makeBundle(sideToRecord(r.local)),
          remote: makeBundle(sideToRecord(r.remote)),
          remoteAuthorLabel: 'Alice',
          localAuthorLabel: 'Bob',
        };
        const commonExactFiles = new Map<string, string>();
        const localRec = sideToRecord(r.local);
        const remoteRec = sideToRecord(r.remote);
        for (const [path, text] of Object.entries(localRec)) {
          if (remoteRec[path] === text) commonExactFiles.set(path, text);
        }

        let outcome = reconcileWorkspaceBundles(input);
        let guard = 0;
        const accumulatedChoices: Record<string, ReconcileChoice> = {};
        while (outcome.kind === 'conflicts' && guard < 4) {
          guard += 1;
          for (const conflict of outcome.conflicts) {
            accumulatedChoices[conflict.resourceId] = preferred;
          }
          outcome = reconcileWithChoices(input, accumulatedChoices);
        }

        const merged = assertMergedNoDuplicates(outcome);
        const regrouped = groupBundleResources(makeBundle(merged));
        for (const res of regrouped.values()) {
          if (res.kind === 'sequence-package') {
            expect(merged[`${res.path}/.forge/plasmid.json`]).toBeDefined();
            expect(merged[`${res.path}/sequence.gb`]).toBeDefined();
          }
        }
        for (const [path, text] of commonExactFiles) {
          expect(merged[path]).toBe(text);
        }

        const nextSide = recordToSide(merged);
        r.base = makeBundle(merged);
        r.local = cloneSide(nextSide);
        r.remote = cloneSide(nextSide);
        m.base = cloneSide(nextSide);
        m.local = cloneSide(nextSide);
        m.remote = cloneSide(nextSide);
      },
      toString: () => `reconcile(${preferred})`,
    });

    const commandArbs = [
      fc
        .tuple(
          fc.constantFrom<'local' | 'remote'>('local', 'remote'),
          fc.constantFrom(...LOOSE_SLOTS),
          fc.constantFrom<'upsert' | 'delete'>('upsert', 'delete'),
          payloadArb
        )
        .map(([side, slot, op, body]) => mutateLooseCmd(side, slot, op, body)),
      fc
        .tuple(
          fc.constantFrom<'local' | 'remote'>('local', 'remote'),
          fc.constantFrom(...SEQ_IDS),
          fc.constantFrom<'edit' | 'move' | 'delete'>('edit', 'move', 'delete'),
          fc.constantFrom(...SEQ_SLOTS),
          payloadArb
        )
        .map(([side, seqId, op, targetSlot, body]) => mutateSeqCmd(side, seqId, op, targetSlot, body)),
      fc.constantFrom<'mine' | 'theirs'>('mine', 'theirs').map((choice) => reconcileCmd(choice)),
    ];

    fc.assert(
      fc.property(fc.commands(commandArbs, { maxCommands: 14 }), (cmds) => {
        const initSide = (): SideState => ({
          loose: new Map([['notes/a.txt', 'init-a']]),
          seqs: new Map([
            ['seq-1', { root: 'plasmids/slot1', content: 'LOCUS init1' }],
            ['seq-2', { root: 'plasmids/slot3', content: 'LOCUS init2' }],
          ]),
        });
        const initRecord = sideToRecord(initSide());
        fc.modelRun(
          () => ({
            model: { base: initSide(), local: initSide(), remote: initSide() },
            real: { base: makeBundle(initRecord), local: initSide(), remote: initSide() },
          }),
          cmds
        );
      }),
      { numRuns: 25 }
    );
  });
});
