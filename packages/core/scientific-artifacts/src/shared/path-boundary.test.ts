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

  it('treats backslashes as literal filename characters on POSIX and does not infer win32 from POSIX paths', () => {
    expect(
      isPathInsideBoundary('/Users/alice/proj\\secret', '/Users/alice/proj', {
        platform: 'posix',
      })
    ).toBe(false);
    expect(isPathInsideBoundary('/Users/alice/proj\\secret', '/Users/alice/proj')).toBe(false);
    expect(pathRelativeToBoundary('/Users/alice/proj\\secret', '/Users/alice/proj')).toBeNull();
    expect(
      isPathInsideBoundary('/Users/alice/proj/file\\name.gb', '/Users/alice/proj', {
        platform: 'posix',
      })
    ).toBe(true);
    expect(
      pathRelativeToBoundary('/Users/alice/proj/file\\name.gb', '/Users/alice/proj', {
        platform: 'posix',
      })
    ).toBe('file\\name.gb');
  });

  it('rejects empty roots, empty candidates, and unnormalized dot traversal segments', () => {
    expect(isPathInsideBoundary('/etc/passwd', '')).toBe(false);
    expect(isPathInsideBoundary('', '/Users/alice/proj')).toBe(false);
    expect(isPathInsideBoundary('', '')).toBe(false);
    expect(isPathInsideBoundary('/ws/../etc/passwd', '/ws')).toBe(false);
    expect(isPathInsideBoundary('/ws/..', '/ws')).toBe(false);
    expect(isPathInsideBoundary('/ws/./a.gb', '/ws')).toBe(false);
    expect(isPathInsideBoundary('/ws/a.gb', '/ws/..')).toBe(false);
    expect(isPathInsideBoundary('C:\\ws\\..\\secret.gb', 'C:\\ws', { platform: 'win32' })).toBe(
      false
    );
    expect(isPathInsideBoundary('C:../secret.gb', 'C:', { platform: 'win32' })).toBe(false);
    expect(isPathInsideBoundary('/ws/.forge/plasmid.json', '/ws')).toBe(true);
    expect(isPathInsideBoundary('/ws/a..b/c.gb', '/ws')).toBe(true);
    expect(isPathInsideBoundary('//server/share/sub/a.gb', '//server/share')).toBe(true);
    expect(isPathInsideBoundary('//server/share-other/a.gb', '//server/share')).toBe(false);
  });
});
