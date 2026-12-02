import { describe, expect, it } from 'vitest';
import {
  isAbsolutePathLike,
  isPathInsideBoundary,
  isSafeWorkspaceRelativePath,
  pathRelativeToBoundary,
  rebasePath,
} from './path-boundary';

describe('scientific-artifacts path-boundary', () => {
  it('detects POSIX, Windows absolute, and Windows drive-relative paths', () => {
    expect(isAbsolutePathLike('/etc/passwd')).toBe(true);
    expect(isAbsolutePathLike('C:\\Windows\\System32')).toBe(true);
    expect(isAbsolutePathLike('C:/Users/demo')).toBe(true);
    expect(isAbsolutePathLike('C:relative.gb')).toBe(true);
    expect(isAbsolutePathLike('sequences/pUC19.gb')).toBe(false);
  });

  it('enforces canonical workspace-relative path validation', () => {
    expect(isSafeWorkspaceRelativePath('sequences/pUC19.gb')).toBe(true);
    expect(isSafeWorkspaceRelativePath('C:foo.gb')).toBe(false);
    expect(isSafeWorkspaceRelativePath('../escape.gb')).toBe(false);
    expect(isSafeWorkspaceRelativePath('bad\x00.gb')).toBe(false);
    expect(isSafeWorkspaceRelativePath('CON.gb')).toBe(false);
    expect(isSafeWorkspaceRelativePath('trailing./a.gb')).toBe(false);
    expect(isSafeWorkspaceRelativePath(' leading.gb')).toBe(false);
  });

  it('guards rebasePath with boundary containment before slicing', () => {
    expect(rebasePath('/old/dir', '/old/dir', '/new/dir')).toBe('/new/dir');
    expect(rebasePath('/old/dir/sub/pUC19.gb', '/old/dir', '/new/dir')).toBe(
      '/new/dir/sub/pUC19.gb'
    );
    expect(() => rebasePath('/old-sibling/pUC19.gb', '/old', '/new')).toThrow(RangeError);
    expect(isPathInsideBoundary('/old/sub/a.gb', '/old')).toBe(true);
    expect(pathRelativeToBoundary('/old/sub/a.gb', '/old')).toBe('sub/a.gb');
  });
});
