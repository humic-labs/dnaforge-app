import { app } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function findCheckoutRoot(start: string): string | null {
  let dir = resolve(start);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(resolve(dir, 'Cargo.toml'))) return dir;
    if (existsSync(resolve(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export function developmentCheckoutRoot(): string | null {
  if (app.isPackaged) return null;
  return findCheckoutRoot(process.cwd()) ?? findCheckoutRoot(app.getAppPath());
}

export function developmentScenarioRoots(): string[] {
  const checkoutRoot = developmentCheckoutRoot();
  return checkoutRoot ? [join(checkoutRoot, 'test-results', 'dev-scenarios')] : [];
}
