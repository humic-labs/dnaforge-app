import { lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { prepareDisposableScenarioProfile } from '../../apps/desktop/src/main/scenario-profile';

export function createDisposableScenarioTestProfile(
  parent: string,
  prefix: string,
  onAllocated?: (path: string) => void
): string {
  const path = mkdtempSync(join(realpathSync(parent), prefix));
  const allocated = lstatSync(path);
  if (!allocated.isDirectory() || allocated.isSymbolicLink()) {
    throw new Error('Fresh scenario test profile allocation is not a physical directory.');
  }
  const assertAllocationUnchanged = (): void => {
    const current = lstatSync(path);
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.uid !== allocated.uid ||
      current.gid !== allocated.gid ||
      current.dev !== allocated.dev ||
      current.ino !== allocated.ino ||
      current.mode !== allocated.mode
    ) {
      throw new Error('Fresh scenario test profile allocation identity changed.');
    }
  };
  onAllocated?.(path);
  assertAllocationUnchanged();
  const approved = prepareDisposableScenarioProfile({
    requested: true,
    argv: [`--user-data-dir=${path}`, '--e2e'],
    defaultUserData: path,
  });
  if (approved !== path) {
    throw new Error(
      'Fresh scenario test profile was not approved by the physical admission owner.'
    );
  }
  assertAllocationUnchanged();
  return path;
}
