import { basename, join, resolve, win32 } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { planMoveIntoDirectory } from '../move-path';

const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);
const suffixArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,4}$/);
const driveArb = fc.constantFrom('C', 'D', 'E', 'Z');

describe('planMoveIntoDirectory property invariants', () => {
  it('rejects self/descendant moves and plans sibling moves on Windows drive and UNC paths', () => {
    const winRootArb = fc.oneof(
      fc
        .tuple(driveArb, fc.array(segArb, { minLength: 1, maxLength: 2 }))
        .map(([drive, parents]) => `${drive}:\\${parents.join('\\')}`),
      fc
        .tuple(segArb, segArb, fc.array(segArb, { minLength: 1, maxLength: 2 }))
        .map(([host, share, parents]) => `\\\\${host}\\${share}\\${parents.join('\\')}`)
    );

    fc.assert(
      fc.property(
        winRootArb,
        segArb,
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        suffixArb,
        (parentDir, itemName, descendants, siblingSuffix) => {
          const src = `${parentDir}\\${itemName}`;
          const descendant = `${src}\\${descendants.join('\\')}`;
          const mixedDescendant = `${src.replace(/\\/g, '/')}/${descendants.join('/')}`;
          const siblingDir = `${src}${siblingSuffix}`;

          expect(planMoveIntoDirectory(src, src)).toEqual({ ok: false, reason: 'into-self' });
          expect(planMoveIntoDirectory(src, descendant)).toEqual({
            ok: false,
            reason: 'into-self',
          });
          expect(planMoveIntoDirectory(src, mixedDescendant)).toEqual({
            ok: false,
            reason: 'into-self',
          });
          expect(planMoveIntoDirectory(src, parentDir)).toEqual({ ok: false, reason: 'noop' });

          const expectedSiblingDest = win32.join(
            win32.resolve(siblingDir),
            win32.basename(win32.resolve(src))
          );
          expect(planMoveIntoDirectory(src, siblingDir)).toEqual({
            ok: true,
            destPath: expectedSiblingDest,
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('enforces noop, into-self, prefix-sibling, and dot normalization on POSIX paths', () => {
    fc.assert(
      fc.property(
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        segArb,
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        suffixArb,
        segArb,
        (parentSegs, itemName, descendants, siblingSuffix, otherDir) => {
          const parentDir = `/${parentSegs.join('/')}`;
          const src = `${parentDir}/${itemName}`;
          const descendant = `${src}/${descendants.join('/')}`;
          const siblingDir = `${src}${siblingSuffix}`;

          expect(planMoveIntoDirectory(src, parentDir)).toEqual({ ok: false, reason: 'noop' });
          expect(planMoveIntoDirectory(src, src)).toEqual({ ok: false, reason: 'into-self' });
          expect(planMoveIntoDirectory(src, descendant)).toEqual({
            ok: false,
            reason: 'into-self',
          });
          expect(planMoveIntoDirectory(src, siblingDir)).toEqual({
            ok: true,
            destPath: join(resolve(siblingDir), basename(resolve(src))),
          });

          const dottedSrc = `${parentDir}/./${itemName}`;
          const dottedDest = `${parentDir}/${otherDir}/../${itemName}${siblingSuffix}`;
          expect(planMoveIntoDirectory(dottedSrc, dottedDest)).toEqual(
            planMoveIntoDirectory(resolve(dottedSrc), resolve(dottedDest))
          );
        }
      ),
      { numRuns: 100 }
    );
  });
});
