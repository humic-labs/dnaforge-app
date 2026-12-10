import { expect, type Page } from '@playwright/test';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import {
  packagedCoordinateFormat,
  coordinateFileStem,
} from '../../../apps/desktop/src/shared/default-molecular-view';
import {
  getCurrentMolecularSnapshot,
  MOLECULAR_DOCUMENT_SUFFIX,
  parseMolecularDocument,
} from '../../../apps/desktop/src/shared/molecular-document';

export function resolveMigratedFixtureSequence(workspaceRoot: string, primaryFile: string): string {
  workspaceFileTreeReadinessEntry(workspaceRoot, primaryFile);
  if (existsSync(primaryFile)) return primaryFile;
  const directory = join(workspaceRoot, '.dnaforge-sequence-migrations');
  if (!existsSync(directory)) return primaryFile;
  const source = relative(workspaceRoot, primaryFile).split(sep).join('/');
  const targets = new Set<string>();
  const contained = (path: string) => {
    const child = relative(realpathSync(workspaceRoot), realpathSync(path));
    if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child))
      throw new Error('Fixture migration output escapes its owning workspace.');
  };
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^attempt-[a-f0-9-]+$/u.test(entry.name)) continue;
    const attempt = join(directory, entry.name);
    if (existsSync(join(attempt, 'cancelled')) || !existsSync(join(attempt, 'manifest.json')))
      continue;
    const manifest = JSON.parse(readFileSync(join(attempt, 'manifest.json'), 'utf8'));
    if (manifest.schema !== 'dnaforge.sequence-migration.v1' || manifest.source !== source)
      continue;
    const plans = readdirSync(attempt)
      .filter((name) => /^plan-[a-f0-9-]+\.json$/u.test(name))
      .map((name) => JSON.parse(readFileSync(join(attempt, name), 'utf8')));
    if (!plans.length || plans.some((plan) => plan.packageCount !== plans.length)) continue;
    for (const plan of plans) {
      if (
        typeof plan.packageRoot !== 'string' ||
        isAbsolute(plan.packageRoot) ||
        plan.packageRoot
          .split(/[\\/]/u)
          .some((part: string) => !part || part === '.' || part === '..') ||
        typeof plan.productFile !== 'string' ||
        basename(plan.productFile) !== plan.productFile
      )
        throw new Error('Fixture sequence migration recorded an invalid native product path.');
      const root = resolve(workspaceRoot, plan.packageRoot);
      const product = join(root, plan.productFile);
      const marker = join(root, '.forge/plasmid.json');
      if (!existsSync(product) || !existsSync(marker)) continue;
      contained(product);
      contained(marker);
      if (!lstatSync(product).isFile() || !lstatSync(marker).isFile())
        throw new Error('Fixture sequence product is not a regular native artifact.');
      const document = JSON.parse(readFileSync(marker, 'utf8'));
      const hash = createHash('sha256').update(readFileSync(product)).digest('hex');
      if (
        document.id !== plan.packageId ||
        document.product?.file !== plan.productFile ||
        hash !== plan.productSha256
      )
        throw new Error(
          'Fixture sequence migration output changed its recorded native identity or content.'
        );
      targets.add(product);
    }
  }
  if (targets.size > 1)
    throw new Error(
      'Fixture source produced multiple native products; select its intended identity explicitly.'
    );
  return [...targets][0] ?? primaryFile;
}

export function coordinateFixtureDigest(file: string | undefined): string | undefined {
  if (!file) return undefined;
  const format = packagedCoordinateFormat(file);
  if (!format || !existsSync(file)) return undefined;
  const bytes = readFileSync(file);
  return createHash('sha256')
    .update(format === 'bcif' ? bytes.toString('base64') : bytes)
    .digest('hex');
}

export function sequenceFixtureCatalogPath(workspaceRoot: string, sourcePath: string): string {
  const productPath = resolveMigratedFixtureSequence(workspaceRoot, sourcePath);
  const packageRoot = dirname(productPath);
  const marker = join(packageRoot, '.forge', 'plasmid.json');
  if (existsSync(marker)) {
    const document = JSON.parse(readFileSync(marker, 'utf8'));
    if (document.product?.file === basename(productPath)) return packageRoot;
  }
  return productPath;
}

export async function waitForPackagedSequence(
  workspaceRoot: string,
  sourcePath: string,
  timeout = 30_000
): Promise<{ product: string; packageRoot: string }> {
  let packaged: { product: string; packageRoot: string } | null = null;
  await expect
    .poll(
      () => {
        const product = resolveMigratedFixtureSequence(workspaceRoot, sourcePath);
        const packageRoot = sequenceFixtureCatalogPath(workspaceRoot, sourcePath);
        packaged =
          packageRoot !== product && existsSync(product) && lstatSync(product).isFile()
            ? { product, packageRoot }
            : null;
        return packaged !== null;
      },
      { timeout, message: `sequence fixture never arrived as a package: ${sourcePath}` }
    )
    .toBe(true);
  if (!packaged) throw new Error(`Sequence fixture has no packaged product: ${sourcePath}`);
  return packaged;
}

export function sequenceFixtureTreeItem(page: Page, workspaceRoot: string, sourcePath: string) {
  const rowPath = sequenceFixtureCatalogPath(workspaceRoot, sourcePath);
  return page.locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(rowPath)}]`);
}

export function workspaceFileTreeReadinessEntry(
  workspaceRoot: string,
  primaryFile: string,
  coordinateDigest?: string
): string {
  const relativePath = relative(resolve(workspaceRoot), resolve(primaryFile));
  if (
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`)
  ) {
    throw new Error(`primary file is outside the workspace: ${primaryFile}`);
  }
  const format = coordinateDigest && packagedCoordinateFormat(primaryFile);
  if (format && coordinateDigest && !relativePath.includes(sep)) {
    if (existsSync(primaryFile)) {
      if (coordinateFixtureDigest(primaryFile) !== coordinateDigest)
        throw new Error(
          `Coordinate fixture source differs from the workspace file: ${primaryFile}`
        );
      return relativePath;
    }
    const stem = coordinateFileStem(relativePath);
    const matches = readdirSync(dirname(primaryFile), { withFileTypes: true }).filter((file) => {
      if (!file.isFile() || !file.name.endsWith(MOLECULAR_DOCUMENT_SUFFIX)) return false;
      const name = file.name.slice(0, -MOLECULAR_DOCUMENT_SUFFIX.length);
      if (
        name !== stem &&
        !(name.startsWith(stem + ' ') && /^\d+$/.test(name.slice(stem.length + 1)))
      )
        return false;
      const document = parseMolecularDocument(readFileSync(join(workspaceRoot, file.name), 'utf8'));
      const coordinates = getCurrentMolecularSnapshot(document).coordinates;
      return (
        coordinates.format === format &&
        coordinates.sha256 === coordinateDigest &&
        createHash('sha256').update(coordinates.text).digest('hex') === coordinateDigest
      );
    });
    if (matches.length !== 1)
      throw new Error(
        `Expected one imported document for coordinate source ${relativePath}; found ${matches.length}.`
      );
    return matches[0].name;
  }
  const [entry] = relativePath.split(sep);
  if (!entry) throw new Error(`primary file has no visible workspace entry: ${primaryFile}`);
  return entry;
}
