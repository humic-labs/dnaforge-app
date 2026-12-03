import fs from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export interface CanonicalWorkspacePathOptions {
  allowDanglingSymlink?: boolean;
}

export function canonicalWorkspacePath(
  path: string,
  options: CanonicalWorkspacePathOptions = {}
): string {
  let ancestor = resolve(path);
  const missingSegments: string[] = [];

  for (;;) {
    try {
      const canonicalAncestor = fs.realpathSync.native(ancestor);
      return resolve(canonicalAncestor, ...missingSegments).normalize('NFC');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

      let existsAsLstat = false;
      try {
        fs.lstatSync(ancestor);
        existsAsLstat = true;
      } catch (lstatError) {
        if ((lstatError as NodeJS.ErrnoException).code !== 'ENOENT') throw lstatError;
      }

      if (existsAsLstat && !options.allowDanglingSymlink) {
        throw error;
      }

      const parent = dirname(ancestor);
      if (parent === ancestor) {
        if (options.allowDanglingSymlink) {
          return resolve(ancestor, ...missingSegments).normalize('NFC');
        }
        throw error;
      }
      missingSegments.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
}

export function workspaceLockKey(
  path: string,
  options: CanonicalWorkspacePathOptions = {}
): string {
  const canonical = canonicalWorkspacePath(path, options);
  return process.platform === 'darwin' || process.platform === 'win32'
    ? canonical.toLocaleLowerCase('en-US')
    : canonical;
}

export function isWorkspacePathAtOrUnder(candidateKey: string, rootKey: string): boolean {
  const fromRoot = relative(rootKey, candidateKey);
  return (
    fromRoot === '' ||
    (!isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`))
  );
}

export function workspacePathKeysOverlap(leftKey: string, rightKey: string): boolean {
  return (
    isWorkspacePathAtOrUnder(rightKey, leftKey) || isWorkspacePathAtOrUnder(leftKey, rightKey)
  );
}
