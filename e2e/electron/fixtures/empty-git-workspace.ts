import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const EMPTY_WORKSPACE_ROOT = join(homedir(), '.waypoint-test');

export interface EmptyTestWorkspace {
  readonly dir: string;
  readonly cleanup: () => void;
}

export function createEmptyTestWorkspace(options?: { name?: string }): EmptyTestWorkspace {
  mkdirSync(EMPTY_WORKSPACE_ROOT, { recursive: true });
  const name = options?.name?.replaceAll(/[^a-zA-Z0-9_-]/g, '-') || 'empty';
  const dir = mkdtempSync(join(EMPTY_WORKSPACE_ROOT, `waypoint-e2e-${name}-`));
  const git = (args: ReadonlyArray<string>): string =>
    execFileSync('git', [...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  git(['init']);
  git(['config', 'user.email', 'test@waypoint.dev']);
  git(['config', 'user.name', 'DNAForge Test']);
  git(['commit', '--allow-empty', '-m', 'Initial empty workspace']);

  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
