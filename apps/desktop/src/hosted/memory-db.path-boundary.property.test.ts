import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createHostedMemoryDb } from './memory-db';

const hexChar = fc.constantFrom(
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'a',
  'b',
  'c',
  'd',
  'e',
  'f'
);

const hexString = (len: number) =>
  fc.array(hexChar, { minLength: len, maxLength: len }).map((chars) => chars.join(''));

const uuidV4Arb = fc
  .tuple(hexString(8), hexString(4), hexString(3), hexString(3), hexString(12))
  .map(([a, b, c, d, e]) => `${a}-${b}-4${c}-8${d}-${e}`);

const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);
const restoreStageSegArb = fc
  .stringMatching(/^[a-zA-Z0-9]{6}$/)
  .map((token) => `.dnaforge-file-restore-${token}`);

function makeSnapshotFile(path: string) {
  return {
    path,
    resourceId: `res-${path}`,
    contentRevision: 'sha256:fixture',
    contentSha256: 'a'.repeat(64),
    sizeBytes: 16,
    contentType: 'text/plain',
  };
}

describe('hosted memory-db registerWorkspaceFile path-boundary ordering', () => {
  it('enforces exact workspace owner boundary before binding validation and leaves catalog tables untouched', async () => {
    await fc.assert(
      fc.asyncProperty(
        uuidV4Arb,
        uuidV4Arb,
        segArb,
        segArb,
        restoreStageSegArb,
        fc.constantFrom<
          | 'other-workspace'
          | 'parent-escape'
          | 'nested-dotdot'
          | 'current-dot'
          | 'prefix-sibling'
          | 'outside-restore-stage'
          | 'empty'
          | 'whitespace'
          | 'relative'
          | 'root-non-folder'
        >(
          'other-workspace',
          'parent-escape',
          'nested-dotdot',
          'current-dot',
          'prefix-sibling',
          'outside-restore-stage',
          'empty',
          'whitespace',
          'relative',
          'root-non-folder'
        ),
        fc.constantFrom<'valid' | 'empty-kind' | 'negative-size' | 'bad-status'>(
          'valid',
          'empty-kind',
          'negative-size',
          'bad-status'
        ),
        async (workspaceId, otherUuidRaw, dirSeg, fileSeg, restoreStageSeg, pathKind, bindingKind) => {
          const otherUuid =
            otherUuidRaw === workspaceId
              ? workspaceId.startsWith('2')
                ? '11111111-1111-4111-8111-111111111111'
                : '22222222-2222-4222-8222-222222222222'
              : otherUuidRaw;
          const root = `/hosted/${workspaceId}`;
          const validRel = `${dirSeg}/${fileSeg}.fa`;
          const source = {
            snapshot: {
              workspaceId,
              revisionId: null,
              revisionNumber: 0,
              files: [makeSnapshotFile(validRel)],
            },
          };
          const db = createHostedMemoryDb(undefined, { getCatalogSource: () => source });

          await db.registerWorkspaceFile({
            path: `${root}/${validRel}`,
            workspaceRoot: root,
            fileKind: 'fasta',
            entityType: 'sequence',
          });

          const entitiesBefore = await db.select('SELECT * FROM catalog_entities');
          const filesBefore = await db.select('SELECT * FROM catalog_entity_files');

          let badPath: string;
          if (pathKind === 'other-workspace') badPath = `/hosted/${otherUuid}/${fileSeg}.fa`;
          else if (pathKind === 'parent-escape') badPath = `${root}/../${fileSeg}.fa`;
          else if (pathKind === 'nested-dotdot') badPath = `${root}/${dirSeg}/../${fileSeg}.fa`;
          else if (pathKind === 'current-dot') badPath = `${root}/./${fileSeg}.fa`;
          else if (pathKind === 'prefix-sibling') badPath = `${root}-${dirSeg}/${fileSeg}.fa`;
          else if (pathKind === 'outside-restore-stage')
            badPath = `/hosted/${otherUuid}/${restoreStageSeg}/${fileSeg}.fa`;
          else if (pathKind === 'empty') badPath = '';
          else if (pathKind === 'whitespace') badPath = '   ';
          else if (pathKind === 'relative') badPath = `${dirSeg}/${fileSeg}.fa`;
          else badPath = root;

          const extraBindingFields =
            bindingKind === 'empty-kind'
              ? { fileKind: '' }
              : bindingKind === 'negative-size'
                ? { fileKind: 'fasta', sizeBytes: -1 }
                : bindingKind === 'bad-status'
                  ? { fileKind: 'fasta', status: 'invalid' as never }
                  : { fileKind: 'fasta' };

          let caughtError: unknown = null;
          try {
            await db.registerWorkspaceFile({
              path: badPath,
              workspaceRoot: root,
              entityType: 'sequence',
              ...extraBindingFields,
            });
          } catch (error) {
            caughtError = error;
          }

          expect(caughtError).toBeInstanceOf(Error);
          const message = (caughtError as Error).message;
          expect(message).toMatch(/must remain inside its exact workspace owner/);
          expect(message).not.toMatch(/Catalog file binding .* is invalid/);
          expect(message).not.toMatch(/cannot be cataloged until publication is complete/);

          expect(await db.select('SELECT * FROM catalog_entities')).toEqual(entitiesBefore);
          expect(await db.select('SELECT * FROM catalog_entity_files')).toEqual(filesBefore);
        }
      ),
      { numRuns: 80 }
    );
  });

  it('accepts declared in-boundary files idempotently and runs binding checks after boundary validation', async () => {
    await fc.assert(
      fc.asyncProperty(
        uuidV4Arb,
        segArb,
        segArb,
        restoreStageSegArb,
        async (workspaceId, dirSeg, fileSeg, restoreStageSeg) => {
          const root = `/hosted/${workspaceId}`;
          const validRel = `${dirSeg}/${fileSeg}.fa`;
          const restoreRel = `${restoreStageSeg}/${fileSeg}.fa`;
          const source = {
            snapshot: {
              workspaceId,
              revisionId: null,
              revisionNumber: 0,
              files: [makeSnapshotFile(validRel), makeSnapshotFile(restoreRel)],
            },
          };
          const db = createHostedMemoryDb(undefined, { getCatalogSource: () => source });

          const first = await db.registerWorkspaceFile({
            path: `${root}/${validRel}`,
            workspaceRoot: root,
            fileKind: 'fasta',
            entityType: 'sequence',
          });
          const second = await db.registerWorkspaceFile({
            path: `${root}/${validRel}`,
            workspaceRoot: root,
            fileKind: 'fasta',
            entityType: 'sequence',
          });
          expect(second.id).toBe(first.id);
          expect(first.locator).toBe(`file://${root}/${validRel}`);

          await expect(
            db.registerWorkspaceFile({
              path: `${root}/${restoreRel}`,
              workspaceRoot: root,
              fileKind: 'fasta',
              entityType: 'sequence',
            })
          ).rejects.toThrow(/cannot be cataloged until publication is complete/);

          await expect(
            db.registerWorkspaceFile({
              path: `${root}/${validRel}`,
              workspaceRoot: root,
              fileKind: '',
              entityType: 'sequence',
            })
          ).rejects.toThrow(/Catalog file binding kind or object identity is invalid/);
        }
      ),
      { numRuns: 40 }
    );
  });
});
