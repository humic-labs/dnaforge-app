import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { workspaceRelativeProjectMemoryPath } from './project-memory-owner';

const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);
const safeDottedSegArb = fc.oneof(fc.constant('.forge'), fc.constant('a..b'), segArb);
const driveArb = fc.constantFrom('C', 'D', 'E', 'Z');

const posixRootArb = fc
  .array(segArb, { minLength: 1, maxLength: 3 })
  .map((segs) => `/${segs.join('/')}`);

const windowsRootArb = fc.oneof(
  fc
    .tuple(driveArb, fc.array(segArb, { minLength: 1, maxLength: 3 }), fc.constantFrom('\\', '/'))
    .map(([drive, segs, sep]) => `${drive}:${sep}${segs.join(sep)}`),
  fc
    .tuple(segArb, segArb, fc.array(segArb, { minLength: 1, maxLength: 2 }))
    .map(([host, share, segs]) => `\\\\${host}\\${share}\\${segs.join('\\')}`)
);

describe('workspaceRelativeProjectMemoryPath property invariants', () => {
  it('throws the parent-segment error for any candidate containing a .. segment under POSIX or Windows roots', () => {
    fc.assert(
      fc.property(
        posixRootArb,
        fc.array(segArb, { minLength: 0, maxLength: 2 }),
        fc.array(segArb, { minLength: 0, maxLength: 2 }),
        fc.boolean(),
        (root, before, after, absolute) => {
          const segments = [...before, '..', ...after];
          const candidate = absolute ? `${root}/${segments.join('/')}` : segments.join('/');
          expect(() =>
            workspaceRelativeProjectMemoryPath({ workspaceRoot: root, path: candidate })
          ).toThrow(/must not contain empty, current, or parent segments/);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        windowsRootArb,
        fc.array(segArb, { minLength: 0, maxLength: 2 }),
        fc.array(segArb, { minLength: 0, maxLength: 2 }),
        fc.constantFrom('\\', '/'),
        (root, before, after, sep) => {
          const segments = [...before, '..', ...after];
          const trimmedRoot = root.replace(/[\\/]+$/, '');
          const candidate = `${trimmedRoot}${sep}${segments.join(sep)}`;
          expect(() =>
            workspaceRelativeProjectMemoryPath({ workspaceRoot: root, path: candidate })
          ).toThrow(/must not contain empty, current, or parent segments/);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('rejects outside paths without .. and POSIX paths containing backslashes with the POSIX workspace-relative error', () => {
    fc.assert(
      fc.property(
        posixRootArb,
        segArb,
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        (root, suffix, subSegs) => {
          const siblingOutside = `${root}-${suffix}/${subSegs.join('/')}`;
          const disjointOutside = `/outside-${suffix}/${subSegs.join('/')}`;
          const backslashInPosixAbs = `${root}/${subSegs.join('\\')}\\leaf.gb`;
          const backslashInPosixRel = `${subSegs.join('\\')}\\leaf.gb`;

          for (const badPath of [
            siblingOutside,
            disjointOutside,
            backslashInPosixAbs,
            backslashInPosixRel,
          ]) {
            expect(() =>
              workspaceRelativeProjectMemoryPath({ workspaceRoot: root, path: badPath })
            ).toThrow(/POSIX workspace-relative/);
          }
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        windowsRootArb,
        segArb,
        fc.array(segArb, { minLength: 1, maxLength: 2 }),
        (root, suffix, subSegs) => {
          const siblingOutside = `${root.replace(/[\\/]+$/, '')}-${suffix}\\${subSegs.join('\\')}`;
          expect(() =>
            workspaceRelativeProjectMemoryPath({ workspaceRoot: root, path: siblingOutside })
          ).toThrow(/POSIX workspace-relative/);
        }
      ),
      { numRuns: 80 }
    );
  });

  it('round-trips clean in-root POSIX and Windows paths to clean POSIX workspace-relative paths idempotently', () => {
    fc.assert(
      fc.property(
        posixRootArb,
        fc.array(safeDottedSegArb, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        (root, relSegs, trailingSlash) => {
          const expected = relSegs.join('/');
          const absCandidate = `${root}/${expected}${trailingSlash ? '/' : ''}`;
          const relCandidate = `${expected}${trailingSlash ? '/' : ''}`;

          const fromAbs = workspaceRelativeProjectMemoryPath({
            workspaceRoot: root,
            path: absCandidate,
          });
          const fromRel = workspaceRelativeProjectMemoryPath({
            workspaceRoot: root,
            path: relCandidate,
          });

          expect(fromAbs).toBe(expected);
          expect(fromRel).toBe(expected);
          expect(fromAbs.startsWith('/')).toBe(false);
          expect(fromAbs.endsWith('/')).toBe(false);
          expect(fromAbs.includes('\\')).toBe(false);
          expect(
            workspaceRelativeProjectMemoryPath({ workspaceRoot: root, path: fromAbs })
          ).toBe(fromAbs);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        windowsRootArb,
        fc.array(safeDottedSegArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom('\\', '/'),
        (root, relSegs, sep) => {
          const expected = relSegs.join('/');
          const candidate = `${root.replace(/[\\/]+$/, '')}${sep}${relSegs.join(sep)}`;
          const result = workspaceRelativeProjectMemoryPath({
            workspaceRoot: root,
            path: candidate,
          });
          expect(result).toBe(expected);
          expect(result.startsWith('/')).toBe(false);
          expect(result.endsWith('/')).toBe(false);
          expect(result.includes('\\')).toBe(false);
          expect(
            workspaceRelativeProjectMemoryPath({ workspaceRoot: root, path: result })
          ).toBe(result);
        }
      ),
      { numRuns: 100 }
    );
  });
});
