import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isPathInsideBoundary,
  normalizePathForBoundary,
  pathRelativeToBoundary,
  rebasePath,
} from './path-boundary';

const safeSeg = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);
const dottedSafeSeg = fc.oneof(
  fc.constant('.forge'),
  fc.constant('a..b'),
  fc.constant('..lead'),
  fc.constant('trail..'),
  safeSeg
);
const posixRootArb = fc
  .array(safeSeg, { minLength: 1, maxLength: 3 })
  .map((segs) => `/${segs.join('/')}`);
const driveLetterArb = fc.constantFrom('A', 'C', 'D', 'E', 'Z', 'c', 'd', 'z');

describe('path-boundary property invariants', () => {
  it('preserves literal backslashes on POSIX, infers POSIX for single-slash roots, and handles UNC boundaries', () => {
    fc.assert(
      fc.property(posixRootArb, safeSeg, safeSeg, (root, seg1, seg2) => {
        const adjacentBackslash = `${root}\\${seg1}`;
        expect(isPathInsideBoundary(adjacentBackslash, root)).toBe(false);
        expect(isPathInsideBoundary(adjacentBackslash, root, { platform: 'posix' })).toBe(false);
        expect(pathRelativeToBoundary(adjacentBackslash, root)).toBeNull();
        expect(pathRelativeToBoundary(adjacentBackslash, root, { platform: 'posix' })).toBeNull();

        const literalBackslashChild = `${root}/${seg1}\\${seg2}`;
        expect(isPathInsideBoundary(literalBackslashChild, root)).toBe(true);
        expect(isPathInsideBoundary(literalBackslashChild, root, { platform: 'posix' })).toBe(true);
        expect(pathRelativeToBoundary(literalBackslashChild, root)).toBe(`${seg1}\\${seg2}`);
        expect(
          pathRelativeToBoundary(literalBackslashChild, root, { platform: 'posix' })
        ).toBe(`${seg1}\\${seg2}`);
      }),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(safeSeg, safeSeg, safeSeg, safeSeg, (host, share, sub, siblingSuffix) => {
        const uncRoot = `//${host}/${share}`;
        const uncInside = `//${host}/${share}/${sub}`;
        const uncCaseFolded = `//${host.toUpperCase()}/${share.toUpperCase()}/${sub}`;
        const uncMixed = `\\\\${host}\\${share}\\${sub}`;
        const uncSibling = `//${host}/${share}-${siblingSuffix}/${sub}`;

        expect(isPathInsideBoundary(uncInside, uncRoot)).toBe(true);
        expect(pathRelativeToBoundary(uncInside, uncRoot)).toBe(sub);
        expect(isPathInsideBoundary(uncCaseFolded, uncRoot.toLowerCase())).toBe(true);
        expect(isPathInsideBoundary(uncMixed, uncRoot)).toBe(true);
        expect(isPathInsideBoundary(uncSibling, uncRoot)).toBe(false);
        expect(pathRelativeToBoundary(uncSibling, uncRoot)).toBeNull();
      }),
      { numRuns: 80 }
    );
  });

  it('rejects empty inputs and dot-traversal segments while accepting legitimate dotted names', () => {
    const dotSeg = fc.constantFrom('.', '..');

    fc.assert(
      fc.property(
        posixRootArb,
        fc.array(safeSeg, { minLength: 0, maxLength: 3 }),
        fc.array(safeSeg, { minLength: 0, maxLength: 3 }),
        dotSeg,
        (root, before, after, dot) => {
          expect(isPathInsideBoundary('', root)).toBe(false);
          expect(isPathInsideBoundary(root, '')).toBe(false);
          expect(isPathInsideBoundary('', '')).toBe(false);
          expect(pathRelativeToBoundary('', root)).toBeNull();
          expect(pathRelativeToBoundary(root, '')).toBeNull();

          const candWithDot = `${root}/${[...before, dot, ...after].join('/')}`;
          expect(isPathInsideBoundary(candWithDot, root)).toBe(false);
          expect(pathRelativeToBoundary(candWithDot, root)).toBeNull();

          const rootWithDot = `${root}/${[...before, dot].join('/')}`;
          const normalCand = `${rootWithDot}/child`;
          expect(isPathInsideBoundary(normalCand, rootWithDot)).toBe(false);
          expect(pathRelativeToBoundary(normalCand, rootWithDot)).toBeNull();
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        driveLetterArb,
        safeSeg,
        safeSeg,
        dotSeg,
        fc.constantFrom('/', '\\'),
        (drive, rootSeg, childSeg, dot, sep) => {
          const winRoot = `${drive}:${sep}${rootSeg}`;
          const winCand = `${drive}:${sep}${rootSeg}${sep}${dot}${sep}${childSeg}`;
          expect(isPathInsideBoundary(winCand, winRoot, { platform: 'win32' })).toBe(false);
          expect(isPathInsideBoundary(winCand, winRoot)).toBe(false);
          expect(pathRelativeToBoundary(winCand, winRoot, { platform: 'win32' })).toBeNull();

          const driveRelative = `${drive}:${dot}/${childSeg}`;
          expect(isPathInsideBoundary(driveRelative, `${drive}:`, { platform: 'win32' })).toBe(
            false
          );
          expect(pathRelativeToBoundary(driveRelative, `${drive}:`, { platform: 'win32' })).toBeNull();
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(posixRootArb, dottedSafeSeg, safeSeg, (root, dotted, leaf) => {
        const candidate = `${root}/${dotted}/${leaf}`;
        expect(isPathInsideBoundary(candidate, root)).toBe(true);
        expect(pathRelativeToBoundary(candidate, root)).toBe(`${dotted}/${leaf}`);
      }),
      { numRuns: 80 }
    );
  });

  it('normalizes multi-slash win32 drive roots to <drive>:/ and preserves containment', () => {
    fc.assert(
      fc.property(
        driveLetterArb,
        fc.integer({ min: 1, max: 6 }),
        fc.constantFrom('/', '\\'),
        fc.array(safeSeg, { minLength: 1, maxLength: 3 }),
        (drive, slashCount, sep, subSegs) => {
          const driveRoot = `${drive}:${sep.repeat(slashCount)}`;
          expect(normalizePathForBoundary(driveRoot, { platform: 'win32' })).toBe(
            `${drive.toLowerCase()}:/`
          );
          const candidate = `${drive}:/${subSegs.join('/')}`;
          expect(isPathInsideBoundary(candidate, driveRoot, { platform: 'win32' })).toBe(true);
          expect(pathRelativeToBoundary(candidate, driveRoot, { platform: 'win32' })).toBe(
            subSegs.join('/')
          );
        }
      ),
      { numRuns: 80 }
    );
  });

  it('keeps isPathInsideBoundary, pathRelativeToBoundary, and rebasePath strictly coherent', () => {
    const scenarioArb = fc
      .tuple(
        posixRootArb,
        posixRootArb,
        fc.array(safeSeg, { minLength: 1, maxLength: 3 }),
        safeSeg,
        fc.constantFrom<
          'equal' | 'inside' | 'sibling' | 'traversal' | 'backslash-adjacent' | 'disjoint'
        >('equal', 'inside', 'sibling', 'traversal', 'backslash-adjacent', 'disjoint')
      )
      .map(([root, newRoot, subSegs, extra, kind]) => {
        let candidate: string;
        if (kind === 'equal') candidate = root;
        else if (kind === 'inside') candidate = `${root}/${subSegs.join('/')}`;
        else if (kind === 'sibling') candidate = `${root}-${extra}/${subSegs.join('/')}`;
        else if (kind === 'traversal') candidate = `${root}/../${subSegs.join('/')}`;
        else if (kind === 'backslash-adjacent') candidate = `${root}\\${subSegs[0]}`;
        else candidate = `/disjoint-${extra}/${subSegs.join('/')}`;
        return { root, newRoot, candidate };
      });

    fc.assert(
      fc.property(scenarioArb, ({ root, newRoot, candidate }) => {
        const inside = isPathInsideBoundary(candidate, root);
        const rel = pathRelativeToBoundary(candidate, root);
        expect(rel !== null).toBe(inside);

        if (inside) {
          const rebased = rebasePath(candidate, root, newRoot);
          if (rel === '') {
            expect(rebased).toBe(newRoot);
          } else {
            expect(rebased).toBe(`${newRoot}/${rel}`);
            expect(isPathInsideBoundary(rebased, newRoot)).toBe(true);
            expect(pathRelativeToBoundary(rebased, newRoot)).toBe(rel);
          }
        } else {
          expect(() => rebasePath(candidate, root, newRoot)).toThrow(RangeError);
        }
      }),
      { numRuns: 150 }
    );
  });
});
