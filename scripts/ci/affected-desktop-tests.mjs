import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { desktopSourceAliases } from '../../apps/desktop/scripts/lib/desktop-source-aliases.mjs';

const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/u;
const DESKTOP_TEST_RE = /\.test\.tsx?$/u;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const PACKAGE_TEST_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|\/__tests__\/)/u;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'coverage', '.stryker-tmp', '.git']);
const RESOLVE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const ESM_EXT_MAP = {
  '.js': ['.ts', '.tsx', '.mts', '.cts', '.jsx'],
  '.jsx': ['.tsx', '.ts', '.js'],
  '.mjs': ['.mts', '.ts'],
  '.cjs': ['.cts', '.ts'],
};
const BUNDLING_TEST_REPO_PATH = 'apps/desktop/src/main/__tests__/bundling.test.ts';
const MANUAL_ASSEMBLY_WRITER_TEST =
  'src/features/assembly-graph/__tests__/inference/generate-browser-data.test.ts';
const AI_INTEGRATION_TEST_RE = /^src\/features\/ai\/__tests__\/integration\/.+\.test\.ts$/u;
const DOC_FILE_RE =
  /^(?:(?:AGENTS|README|CONTRIBUTING|MAINTAINING|CHANGELOG|CODE_OF_CONDUCT|SECURITY|NOTICE|CLA)\.md|(?:docs|skills)\/.+\.md|LICENSE)$/u;
const PACKAGE_CONFIG_RE = /(?:^|\/)(?:package\.json|vitest[^/]*\.[cm]?[jt]s)$/u;

const SPECIFIER_PATTERNS = [
  /(?:[}\w$*]|\s)from\s*(['"])([^'"\r\n]+)\1/gu,
  /(?:^|[;\r\n])\s*import\s*(['"])([^'"\r\n]+)\1/gu,
  /\b(?:import|require)\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?(['"])([^'"\r\n]+)\1/gu,
  /\bvi\.(?:mock|doMock|unmock|importActual|importMock)\s*(?:<[^;]{1,200}>)?\s*\(\s*(['"])([^'"\r\n]+)\1/gu,
  /\bnew\s+URL\s*\(\s*(['"])([^'"\r\n]+)\1\s*,\s*import\.meta\.url\s*\)/gu,
];

function toPosix(value) {
  return value.replaceAll('\\', '/');
}

function isDocFile(file) {
  return DOC_FILE_RE.test(file);
}

function isNonDesktopLanguagePath(file) {
  return file.startsWith('apps/api/') || file.startsWith('packages/annotation/');
}

function isExcludedDesktopTest(normalized) {
  return AI_INTEGRATION_TEST_RE.test(normalized) || normalized === MANUAL_ASSEMBLY_WRITER_TEST;
}

function normalizeDesktopTest(repoPath) {
  if (repoPath.startsWith('apps/desktop/src/') && DESKTOP_TEST_RE.test(repoPath)) {
    const normalized = repoPath.slice('apps/desktop/'.length);
    return isExcludedDesktopTest(normalized) ? null : normalized;
  }
  if (repoPath.startsWith('e2e/helpers/') && repoPath.endsWith('.test.ts')) {
    return `../../${repoPath}`;
  }
  return null;
}

function pkgRootNode(name) {
  return `pkg-root:${name}`;
}

function walkSourceFiles(root, relDir, out) {
  const fullDir = path.join(root, relDir);
  if (!existsSync(fullDir)) return;
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const nextRel = `${relDir}/${entry.name}`;
      if (nextRel === 'packages/annotation') continue;
      walkSourceFiles(root, nextRel, out);
    } else if (entry.isFile() && SOURCE_EXT_RE.test(entry.name)) {
      out.push(`${relDir}/${entry.name}`);
    }
  }
}

function discoverWorkspacePackages(root) {
  const packagesDir = path.join(root, 'packages');
  if (!existsSync(packagesDir)) return [];
  const results = [];
  const scan = (relDir, depth) => {
    const fullDir = path.join(root, relDir);
    if (!existsSync(fullDir)) return;
    const pkgJson = path.join(fullDir, 'package.json');
    if (depth > 0 && existsSync(pkgJson)) {
      const manifest = JSON.parse(readFileSync(pkgJson, 'utf8'));
      if (typeof manifest.name === 'string' && manifest.name.length > 0) {
        results.push({
          name: manifest.name,
          dir: relDir,
          exports: manifest.exports ?? null,
          main: typeof manifest.main === 'string' ? manifest.main : null,
          module: typeof manifest.module === 'string' ? manifest.module : null,
        });
      }
      return;
    }
    if (depth >= 2) return;
    for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const nextRel = `${relDir}/${entry.name}`;
      if (nextRel === 'packages/annotation') continue;
      scan(nextRel, depth + 1);
    }
  };
  scan('packages', 0);
  return results.sort((a, b) => b.name.length - a.name.length);
}

function loadDesktopAliases(root) {
  const desktop = path.join(root, 'apps/desktop');
  const manifest = path.join(desktop, 'source-aliases.json');
  const vitestConfig = path.join(desktop, 'vitest.config.ts');
  const aliases = new Map([['@', 'apps/desktop/src']]);
  function add(key, file) {
    const target = toPosix(path.relative(root, file));
    if (!target.startsWith('..')) aliases.set(key, target);
  }
  if (existsSync(manifest)) {
    const sources = desktopSourceAliases(
      desktop,
      'unit',
      JSON.parse(readFileSync(manifest, 'utf8'))
    );
    for (const [key, target] of Object.entries(sources)) add(key, target);
  } else if (existsSync(vitestConfig)) {
    const re =
      /['"]([^'"]+)['"]\s*:\s*path\.resolve\s*\(\s*__dirname\s*,\s*['"]([^'"]+)['"]\s*,?\s*\)/gu;
    for (const [, key, target] of readFileSync(vitestConfig, 'utf8').matchAll(re)) {
      add(key, path.resolve(desktop, target));
    }
  }
  return [...aliases.entries()]
    .map(([key, target]) => ({ key, target }))
    .sort((a, b) => b.key.length - a.key.length);
}

function extractSpecifiers(content) {
  const specifiers = new Set();
  for (const pattern of SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(content)) !== null) {
      const raw = match[2];
      const cleaned = raw.replace(/[?#].*$/u, '');
      if (cleaned) specifiers.add(cleaned);
    }
  }
  return specifiers;
}

function collectExportTargets(entry, out = []) {
  if (typeof entry === 'string') {
    if (!out.includes(entry)) out.push(entry);
    return out;
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return out;
  const preferred = ['import', 'default', 'module', 'require', 'types'];
  for (const key of preferred) {
    if (Object.hasOwn(entry, key)) collectExportTargets(entry[key], out);
  }
  for (const [key, value] of Object.entries(entry)) {
    if (!preferred.includes(key)) collectExportTargets(value, out);
  }
  return out;
}

function resolveCandidate(repoBase, allSourceFiles) {
  const normalized = path.posix.normalize(repoBase).replace(/\/+$/u, '');
  if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized === '..') {
    return null;
  }
  if (allSourceFiles.has(normalized)) return normalized;
  const ext = path.posix.extname(normalized);
  if (Object.hasOwn(ESM_EXT_MAP, ext)) {
    const stem = normalized.slice(0, -ext.length);
    for (const replacement of ESM_EXT_MAP[ext]) {
      const candidate = `${stem}${replacement}`;
      if (allSourceFiles.has(candidate)) return candidate;
    }
  }
  for (const suffix of RESOLVE_EXTS) {
    const candidate = `${normalized}${suffix}`;
    if (allSourceFiles.has(candidate)) return candidate;
  }
  for (const suffix of RESOLVE_EXTS) {
    const candidate = `${normalized}/index${suffix}`;
    if (allSourceFiles.has(candidate)) return candidate;
  }
  return null;
}

function isNonSourceExportTarget(target) {
  const ext = path.posix.extname(target);
  return Boolean(ext) && !SOURCE_EXT_RE.test(target);
}

function resolvePackageExportTargets(pkg, targets, allSourceFiles) {
  const hits = [];
  let sawNonSourceAsset = false;
  for (const target of targets) {
    if (typeof target !== 'string') continue;
    const joined = path.posix.normalize(path.posix.join(pkg.dir, target));
    const hit = resolveCandidate(joined, allSourceFiles);
    if (hit) {
      if (!hits.includes(hit)) hits.push(hit);
    } else if (isNonSourceExportTarget(target)) {
      sawNonSourceAsset = true;
    }
  }
  return { hits, sawNonSourceAsset };
}

function resolveSpecifier(fromFile, spec, ctx) {
  const { allSourceFiles, packages, aliases } = ctx;
  if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
    const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
    const hit = resolveCandidate(joined, allSourceFiles);
    return hit ? [hit] : [];
  }

  const pkg = packages.find((entry) => spec === entry.name || spec.startsWith(`${entry.name}/`));
  if (pkg) {
    if (spec === pkg.name) {
      const nodes = [pkgRootNode(pkg.name)];
      const rootTargets = [];
      if (pkg.exports) {
        if (typeof pkg.exports === 'string') rootTargets.push(pkg.exports);
        else if (Object.hasOwn(pkg.exports, '.'))
          collectExportTargets(pkg.exports['.'], rootTargets);
      }
      if (pkg.module) rootTargets.push(pkg.module);
      if (pkg.main) rootTargets.push(pkg.main);
      const { hits } = resolvePackageExportTargets(pkg, rootTargets, allSourceFiles);
      for (const hit of hits) nodes.push(hit);
      const exactAlias = aliases.find((alias) => alias.key === spec);
      if (exactAlias) {
        const aliasHit = resolveCandidate(exactAlias.target, allSourceFiles);
        if (aliasHit && !nodes.includes(aliasHit)) nodes.push(aliasHit);
      }
      return nodes;
    }

    const subpath = spec.slice(pkg.name.length + 1);
    const exportKey = `./${subpath}`;
    const exactAlias = aliases.find((alias) => alias.key === spec);
    if (exactAlias) {
      const aliasHit = resolveCandidate(exactAlias.target, allSourceFiles);
      if (aliasHit) return [aliasHit];
    }

    if (pkg.exports && typeof pkg.exports === 'object' && !Array.isArray(pkg.exports)) {
      if (Object.hasOwn(pkg.exports, exportKey)) {
        const targets = collectExportTargets(pkg.exports[exportKey]);
        const { hits, sawNonSourceAsset } = resolvePackageExportTargets(
          pkg,
          targets,
          allSourceFiles
        );
        if (hits.length > 0) return hits;
        if (sawNonSourceAsset) return [];
        return [pkgRootNode(pkg.name)];
      }
      for (const [pattern, value] of Object.entries(pkg.exports)) {
        const starIndex = pattern.indexOf('*');
        if (starIndex === -1) continue;
        const prefix = pattern.slice(0, starIndex);
        const suffix = pattern.slice(starIndex + 1);
        if (
          exportKey.startsWith(prefix) &&
          exportKey.endsWith(suffix) &&
          exportKey.length >= prefix.length + suffix.length
        ) {
          const matched = exportKey.slice(prefix.length, exportKey.length - suffix.length);
          const targets = collectExportTargets(value).map((target) =>
            target.replaceAll('*', matched)
          );
          const { hits, sawNonSourceAsset } = resolvePackageExportTargets(
            pkg,
            targets,
            allSourceFiles
          );
          if (hits.length > 0) return hits;
          if (sawNonSourceAsset) return [];
          return [pkgRootNode(pkg.name)];
        }
      }
    }

    const prefixAlias = aliases.find((alias) => alias.key === pkg.name);
    if (prefixAlias) {
      const aliasHit = resolveCandidate(
        path.posix.join(prefixAlias.target, subpath),
        allSourceFiles
      );
      if (aliasHit) return [aliasHit];
    }

    return [pkgRootNode(pkg.name)];
  }

  for (const alias of aliases) {
    if (spec === alias.key) {
      const hit = resolveCandidate(alias.target, allSourceFiles);
      return hit ? [hit] : [];
    }
    if (spec.startsWith(`${alias.key}/`)) {
      const rest = spec.slice(alias.key.length + 1);
      const hit = resolveCandidate(path.posix.join(alias.target, rest), allSourceFiles);
      return hit ? [hit] : [];
    }
  }

  return [];
}

function addReverseEdge(reverseGraph, dependency, importer) {
  let set = reverseGraph.get(dependency);
  if (!set) {
    set = new Set();
    reverseGraph.set(dependency, set);
  }
  set.add(importer);
}

export function selectAffectedDesktopTests({
  root,
  changedPaths,
  maxShards = 4,
  maxAffectedFiles = 500,
}) {
  assert.ok(typeof root === 'string' && root.length > 0, 'Repository root is required');
  assert.ok(Array.isArray(changedPaths) && changedPaths.length > 0, 'Changed paths are missing');
  assert.ok(
    changedPaths.every(
      (file) =>
        typeof file === 'string' &&
        file.length > 0 &&
        !file.startsWith('/') &&
        !file.includes('\0') &&
        !file.split('/').includes('..')
    ),
    'Changed paths must be repository relative'
  );
  assert.ok(Number.isInteger(maxShards) && maxShards > 0, 'maxShards must be a positive integer');
  assert.ok(
    Number.isInteger(maxAffectedFiles) && maxAffectedFiles > 0,
    'maxAffectedFiles must be a positive integer'
  );

  const fullShards = Array.from({ length: maxShards }, (_, index) => index + 1);
  const full = (reason) => ({ mode: 'full', reason, files: null, shards: fullShards });

  const desktopRelevant = [];
  for (const file of changedPaths) {
    if (isDocFile(file) || isNonDesktopLanguagePath(file)) continue;
    if (!file.startsWith('apps/desktop/') && !file.startsWith('packages/')) {
      return full('global-or-non-desktop-config');
    }
    if (file.startsWith('apps/desktop/')) {
      if (!file.startsWith('apps/desktop/src/')) {
        return full('desktop-config-or-harness');
      }
      if (file.startsWith('apps/desktop/src/test/')) {
        return full('desktop-test-harness');
      }
      if (!SOURCE_EXT_RE.test(file)) {
        return full('non-ts-asset');
      }
      if (!existsSync(path.join(root, file)) && !TEST_FILE_RE.test(file)) {
        return full('deleted-source-file');
      }
      desktopRelevant.push(file);
      continue;
    }
    if (PACKAGE_CONFIG_RE.test(file)) {
      return full('package-config-change');
    }
    if (!SOURCE_EXT_RE.test(file)) {
      return full('non-ts-asset');
    }
    if (!existsSync(path.join(root, file)) && !PACKAGE_TEST_RE.test(file)) {
      return full('deleted-source-file');
    }
    desktopRelevant.push(file);
  }

  if (desktopRelevant.length === 0) {
    return { mode: 'none', reason: 'no-desktop-changes', files: [], shards: [] };
  }

  const discoveredList = [];
  walkSourceFiles(root, 'apps/desktop/src', discoveredList);
  walkSourceFiles(root, 'packages', discoveredList);
  walkSourceFiles(root, 'e2e/helpers', discoveredList);

  const allSourceFiles = new Set(discoveredList);
  const desktopTests = new Map();
  const desktopTestsByDir = new Map();
  for (const repoPath of discoveredList) {
    const normalized = normalizeDesktopTest(repoPath);
    if (!normalized) continue;
    desktopTests.set(repoPath, normalized);
    const dir = path.posix.dirname(repoPath);
    let bucket = desktopTestsByDir.get(dir);
    if (!bucket) {
      bucket = [];
      desktopTestsByDir.set(dir, bucket);
    }
    bucket.push({ repoPath, normalized, base: path.posix.basename(repoPath) });
  }

  const packages = discoverWorkspacePackages(root);
  const aliases = loadDesktopAliases(root);
  const packagesByDirDesc = [...packages].sort((a, b) => b.dir.length - a.dir.length);
  const reverseGraph = new Map();

  for (const repoPath of discoveredList) {
    if (repoPath.startsWith('packages/') && !PACKAGE_TEST_RE.test(repoPath)) {
      const owner = packagesByDirDesc.find((pkg) => repoPath.startsWith(`${pkg.dir}/`));
      if (owner) addReverseEdge(reverseGraph, repoPath, pkgRootNode(owner.name));
    }
  }

  const resolverCtx = { allSourceFiles, packages, aliases };
  for (const repoPath of discoveredList) {
    const content = readFileSync(path.join(root, repoPath), 'utf8');
    for (const spec of extractSpecifiers(content)) {
      const targets = resolveSpecifier(repoPath, spec, resolverCtx);
      for (const target of targets) {
        addReverseEdge(reverseGraph, target, repoPath);
      }
    }
  }

  const selectedTests = new Set();
  const queue = [];
  const visited = new Set();

  for (const file of desktopRelevant) {
    if (
      (file.startsWith('apps/desktop/src/main/') || file.startsWith('apps/desktop/src/preload/')) &&
      desktopTests.has(BUNDLING_TEST_REPO_PATH)
    ) {
      selectedTests.add(desktopTests.get(BUNDLING_TEST_REPO_PATH));
    }

    if (desktopTests.has(file)) {
      selectedTests.add(desktopTests.get(file));
    }

    if (file.startsWith('apps/desktop/src/') && !TEST_FILE_RE.test(file)) {
      const dir = path.posix.dirname(file);
      const stem = path.posix.basename(file).replace(SOURCE_EXT_RE, '');
      if (stem.length > 0) {
        for (const entry of desktopTestsByDir.get(dir) ?? []) {
          if (
            entry.base === `${stem}.test.ts` ||
            entry.base === `${stem}.test.tsx` ||
            (entry.base.startsWith(`${stem}.`) && DESKTOP_TEST_RE.test(entry.base))
          ) {
            selectedTests.add(entry.normalized);
          }
        }
        for (const entry of desktopTestsByDir.get(`${dir}/__tests__`) ?? []) {
          if (entry.base.startsWith(stem) && DESKTOP_TEST_RE.test(entry.base)) {
            selectedTests.add(entry.normalized);
          }
        }
      }
    }

    if (allSourceFiles.has(file) && !visited.has(file)) {
      visited.add(file);
      queue.push(file);
    }
  }

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (desktopTests.has(current)) {
      selectedTests.add(desktopTests.get(current));
    }
    const importers = reverseGraph.get(current);
    if (!importers) continue;
    for (const importer of importers) {
      if (!visited.has(importer)) {
        visited.add(importer);
        queue.push(importer);
      }
    }
  }

  const files = [...selectedTests].sort();
  if (files.length === 0) {
    const allPackageTests = desktopRelevant.every(
      (file) => file.startsWith('packages/') && PACKAGE_TEST_RE.test(file)
    );
    if (allPackageTests) {
      return { mode: 'none', reason: 'package-test-only', files: [], shards: [] };
    }
    return full('unmapped-source-fallback');
  }

  if (files.length > maxAffectedFiles) {
    return full('exceeded-affected-threshold');
  }

  const shardCount = Math.max(1, Math.min(maxShards, Math.ceil(files.length / 20)));
  const shards = Array.from({ length: shardCount }, (_, index) => index + 1);
  return { mode: 'affected', reason: 'reverse-import-graph', files, shards };
}
