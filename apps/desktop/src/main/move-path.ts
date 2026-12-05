import { basename, join, resolve, win32 } from 'path';

import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';

export type MovePlan = { ok: true; destPath: string } | { ok: false; reason: 'noop' | 'into-self' };

function isWindowsPath(value: string): boolean {
  return /^(?:[A-Za-z]:|\\\\)/.test(value);
}

export function planMoveIntoDirectory(sourcePath: string, destinationDir: string): MovePlan {
  const pathApi =
    isWindowsPath(sourcePath) || isWindowsPath(destinationDir)
      ? win32
      : { resolve, join, basename };
  const src = pathApi.resolve(sourcePath);
  const destDir = pathApi.resolve(destinationDir);
  const destPath = pathApi.join(destDir, pathApi.basename(src));
  if (destPath === src) return { ok: false, reason: 'noop' };
  if (isPathInsideBoundary(destDir, src)) return { ok: false, reason: 'into-self' };
  return { ok: true, destPath };
}
