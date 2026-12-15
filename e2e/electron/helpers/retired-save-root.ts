import { lstatSync, renameSync } from 'node:fs';

export async function retainAndRestoreSaveRoot({
  root,
  retiredRoot,
  retainEvidence,
}: {
  root: string;
  retiredRoot: string;
  retainEvidence: () => Promise<void>;
}): Promise<unknown[]> {
  const failures: unknown[] = [];
  try {
    await retainEvidence();
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      if (!lstatSync(root, { throwIfNoEntry: false })) renameSync(retiredRoot, root);
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}
