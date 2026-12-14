import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function scientificHistoryReuse(
  receiptPath: string | undefined,
  sourceCapture: string | undefined,
  pin:
    | 'scientific-cloud-current-source'
    | 'scientific-cloud-independent-receiver' = 'scientific-cloud-current-source'
) {
  if (!receiptPath) return null;
  if (!sourceCapture) throw new Error('Reusing scientific history requires its protected input.');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    format: string;
    version: number;
    pin?: string;
    status: string;
    cleanup: string;
    ownerPid: number;
    writerPids: number[];
    protectedRoots: string[];
    roots: { kind: string; path: string; dev: number; ino: number; marker?: string }[];
  };
  if (
    receipt.format !== 'dnaforge.e2e3243-recovery-test-attempt' ||
    receipt.version !== 1 ||
    receipt.pin !== pin ||
    receipt.cleanup !== 'pinned' ||
    !['failed', 'passed', 'interrupted'].includes(receipt.status) ||
    !receipt.protectedRoots.includes(realpathSync(sourceCapture)) ||
    receipt.roots.length !== 2
  )
    throw new Error('Use the exact stopped, pinned scientific history source scenario.');
  for (const pid of [receipt.ownerPid, ...receipt.writerPids]) {
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false;
      else throw error;
    }
    if (alive) throw new Error('The scientific history scenario still has a live owner or writer.');
  }
  for (const root of receipt.roots) {
    const stat = lstatSync(root.path);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      realpathSync(root.path) !== root.path ||
      stat.dev !== root.dev ||
      stat.ino !== root.ino ||
      stat.uid !== process.getuid?.()
    )
      throw new Error('The scientific history scenario directory identity changed.');
    if (
      root.kind === 'profile' &&
      readFileSync(join(root.path, '.dnaforge-disposable-scenario.json'), 'utf8') !== root.marker
    )
      throw new Error('The scientific history scenario marker changed.');
  }
  const workspace = receipt.roots.find((root) => root.kind === 'workspace');
  const profile = receipt.roots.find((root) => root.kind === 'profile');
  if (!workspace || !profile)
    throw new Error('The scientific history scenario has incomplete ownership.');
  return { workspace: workspace.path, profile: profile.path, previousReceipt: receiptPath };
}
