const { existsSync, lstatSync, readFileSync, realpathSync, statSync } = require('fs');
const { execFileSync } = require('child_process');
const { dirname, join, resolve, relative, isAbsolute, sep } = require('path');
const { createRequire } = require('node:module');
const globPkg = require('glob');
const APPLICATION_ROOT = realpathSync(join(__dirname, '../..'));

const globSync =
  typeof globPkg.globSync === 'function'
    ? globPkg.globSync
    : typeof globPkg.sync === 'function'
      ? globPkg.sync
      : globPkg.default?.sync || globPkg;

const DESKTOP_OUT = join(APPLICATION_ROOT, 'apps/desktop/out/main/index.js');
const REPO_ROOT = join(__dirname, '../..');
const DESKTOP_BUILD_ARTIFACTS = [
  DESKTOP_OUT,
  join(APPLICATION_ROOT, 'apps/desktop/out/preload/index.js'),
  join(APPLICATION_ROOT, 'apps/desktop/out/renderer/index.html'),
];
const RENDERER_INDEX_HTML = join(APPLICATION_ROOT, 'apps/desktop/out/renderer/index.html');
const DESKTOP_SOURCE_GLOB = join(APPLICATION_ROOT, 'apps/desktop/src/**/*.{ts,tsx,js,jsx,css}');
const RENDERER_ASSET_GLOB = join(APPLICATION_ROOT, 'apps/desktop/out/renderer/assets/*.js');
const RENDERER_RELEASE_SOURCES = join(
  APPLICATION_ROOT,
  'apps/desktop/out/renderer/release-sources.renderer.json'
);
const DUGITE_PROVISIONER = join(APPLICATION_ROOT, 'apps/desktop/scripts/ensure-dugite-git.cjs');

function ensureDugiteRuntime(options = {}) {
  const run = options.execFileSync || execFileSync;
  const provisioner = options.provisioner || DUGITE_PROVISIONER;
  run(process.execPath, [provisioner], {
    cwd: options.repoRoot || APPLICATION_ROOT,
    stdio: 'inherit',
  });
}

function ensureElectronSqliteRuntime(options = {}) {
  const repoRoot = options.repoRoot || APPLICATION_ROOT;
  const requireFromDesktop = createRequire(join(repoRoot, 'apps/desktop/package.json'));
  const electronPath = requireFromDesktop('electron');
  const sqliteEntry = requireFromDesktop.resolve('better-sqlite3');
  const probe = `
    const Database = require(${JSON.stringify(sqliteEntry)});
    const database = new Database(':memory:');
    try {
      const ready = database.prepare('SELECT 1 AS ready').get().ready;
      const nativeBinding = Object.keys(require.cache).find(
        (file) => file.endsWith('.node') && file.includes('better-sqlite3')
      );
      process.stdout.write(JSON.stringify({
        ready, nativeBinding, arch: process.arch, electron: process.versions.electron
      }));
    } finally {
      database.close();
    }
  `;
  const run = options.execFileSync || execFileSync;
  const report = JSON.parse(
    run(electronPath, ['-e', probe], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
  );
  if (
    report?.ready !== 1 ||
    typeof report.electron !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[-+].*)?$/u.test(report.electron) ||
    typeof report.arch !== 'string' ||
    report.arch.length === 0 ||
    typeof report.nativeBinding !== 'string' ||
    !report.nativeBinding.endsWith('.node') ||
    !existsSync(report.nativeBinding)
  ) {
    throw new Error('The locked SQLite driver did not initialize inside Electron.');
  }
  return report;
}

module.exports = function globalSetup() {
  if (!existsSync(DESKTOP_OUT)) {
    throw new Error('Electron build missing. Run:\n  cd apps/desktop && npx electron-vite build');
  }

  assertElectronBuildIsFresh();
  assertElectronBuildFingerprintsMatch();
  assertElectronTestBridgeBuild();
  ensureDugiteRuntime();
  ensureNcbiJourneyNativeHelpers();

  ensureElectronSqliteRuntime();
};

function ensureNcbiJourneyNativeHelpers(options = {}) {
  const env = options.env || process.env;
  if (
    env.WAYPOINT_NCBI_REFERENCE_JOURNEY_E2E !== '1' &&
    env.WAYPOINT_CUSTOM_REFERENCE_PILEUP_E2E !== '1' &&
    env.WAYPOINT_HOSTED_REFERENCE_RAW_FALLBACK_E2E !== '1'
  ) {
    return;
  }

  const run = options.execFileSync || execFileSync;
  const fileExists = options.existsSync || existsSync;
  const log = options.log || console.log;
  const repoRoot = options.repoRoot || APPLICATION_ROOT;
  const helpers = ['dna-indexer', 'dna-coverage'];
  const explicitHelperPaths = [
    ['DNA_INDEXER_PATH', env.DNA_INDEXER_PATH?.trim()],
    ['DNA_COVERAGE_PATH', env.DNA_COVERAGE_PATH?.trim()],
  ];
  if (explicitHelperPaths.some(([, path]) => path)) {
    const unset = explicitHelperPaths.filter(([, path]) => !path).map(([name]) => name);
    if (unset.length > 0) {
      throw new Error(
        `The real custom-reference journeys require both explicit native-helper paths; missing ${unset.join(', ')}.`
      );
    }
    const missing = explicitHelperPaths
      .filter(([, path]) => !fileExists(path))
      .map(([name, path]) => `${name}=${path}`);
    if (missing.length > 0) {
      throw new Error(
        `The explicit native helpers required by the real custom-reference journeys are unavailable: ${missing.join(', ')}`
      );
    }
    log('[electron e2e] Using provisioned real-journey native helpers.');
    return;
  }

  log('[electron e2e] Ensuring real custom-reference journey native helpers are current...');
  try {
    run('cargo', ['build', '--release', '--bin', 'dna-indexer', '--bin', 'dna-coverage'], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
  } catch (cause) {
    throw new Error(
      'Could not build the native helpers required by the real custom-reference journeys. ' +
        'Install the Rust toolchain and retry.',
      { cause }
    );
  }

  const helperPaths = new Map(
    helpers.map((helper) => [helper, join(repoRoot, 'target', 'release', helper)])
  );
  const missing = [...helperPaths.values()].filter((path) => !fileExists(path));
  if (missing.length > 0) {
    throw new Error(
      `Cargo completed without producing the native helpers required by the real custom-reference journeys: ${missing.join(', ')}`
    );
  }
  env.DNA_INDEXER_PATH = helperPaths.get('dna-indexer');
  env.DNA_COVERAGE_PATH = helperPaths.get('dna-coverage');
}

module.exports.ensureElectronSqliteRuntime = ensureElectronSqliteRuntime;
module.exports.ensureNcbiJourneyNativeHelpers = ensureNcbiJourneyNativeHelpers;
module.exports.ensureDugiteRuntime = ensureDugiteRuntime;

function assertElectronBuildIsFresh() {
  const missingArtifact = DESKTOP_BUILD_ARTIFACTS.find((artifact) => !existsSync(artifact));
  if (missingArtifact) {
    throw new Error(
      `Electron build artifact missing: ${missingArtifact}\n` +
        'Run:\n  pnpm --dir apps/desktop run build'
    );
  }

  const oldestBuildArtifact = DESKTOP_BUILD_ARTIFACTS.map((artifact) => ({
    path: artifact,
    mtimeMs: statSync(artifact).mtimeMs,
  })).sort((a, b) => a.mtimeMs - b.mtimeMs)[0];
  const sourceFiles = globSync(DESKTOP_SOURCE_GLOB).filter(
    (file) => !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)
  );
  const newestSource = sourceFiles
    .map((file) => ({ path: file, mtimeMs: statSync(file).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];

  if (!newestSource) return;

  if (newestSource.mtimeMs > oldestBuildArtifact.mtimeMs + 1000) {
    throw new Error(
      'Electron build is stale; E2E would run an old renderer bundle.\n' +
        `  Newest source: ${newestSource.path}\n` +
        `  Oldest build artifact: ${oldestBuildArtifact.path}\n` +
        'Run:\n  pnpm --dir apps/desktop run build'
    );
  }
}

function rendererEntryAssets({
  rendererRoot = join(APPLICATION_ROOT, 'apps/desktop/out/renderer'),
  rendererIndexHtml = RENDERER_INDEX_HTML,
} = {}) {
  const rendererIndex = readFileSync(rendererIndexHtml, 'utf8');
  return Array.from(rendererIndex.matchAll(/<script\b[^>]*\bsrc=["']([^"']+\.js)["']/g))
    .map((match) => match[1])
    .map((src) => {
      const file = resolve(rendererRoot, src.replace(/^(?:\.\/|\/)/, ''));
      const inside = relative(rendererRoot, file);
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
        throw new Error('Electron renderer entry escapes the build directory');
      }
      return file;
    })
    .filter((file) => existsSync(file));
}

function uniqueFingerprint(text, pattern, label) {
  const fingerprints = new Set(Array.from(text.matchAll(pattern), (match) => match[1]));
  if (fingerprints.size !== 1) {
    throw new Error(
      `Electron ${label} does not contain exactly one runtime source fingerprint; found ${fingerprints.size}.\n` +
        'Run:\n  pnpm --dir apps/desktop run build:e2e'
    );
  }
  return [...fingerprints][0];
}

function assertElectronBuildFingerprintsMatch(options = {}) {
  const readText = options.readFileSync || readFileSync;
  const mainPath = options.mainPath || DESKTOP_OUT;
  const rendererPaths = options.rendererPaths || rendererEntryAssets();
  if (rendererPaths.length === 0) {
    throw new Error(
      'Electron renderer index.html does not reference a JavaScript entry asset.\n' +
        `  Renderer index: ${RENDERER_INDEX_HTML}\n` +
        'Run:\n  pnpm --dir apps/desktop run build:e2e'
    );
  }

  const mainFingerprint = uniqueFingerprint(
    readText(mainPath, 'utf8'),
    /sourceBuildFingerprint:\s*["']([0-9a-f]{64})["']/g,
    'main bundle'
  );
  const rendererFingerprint = uniqueFingerprint(
    rendererPaths.map((path) => readText(path, 'utf8')).join('\n'),
    /mode:\s*["'][^"']+["']\s*,\s*sourceFingerprint:\s*["']([0-9a-f]{64})["']/g,
    'renderer entry bundle'
  );
  if (mainFingerprint !== rendererFingerprint) {
    throw new Error(
      'Electron build mixes main and renderer bundles from different source states.\n' +
        `  Main fingerprint: ${mainFingerprint}\n` +
        `  Renderer fingerprint: ${rendererFingerprint}\n` +
        'Run:\n  pnpm --dir apps/desktop run build:e2e'
    );
  }
  if (options.expectedFingerprint && mainFingerprint !== options.expectedFingerprint) {
    throw new Error('Electron build does not match the current test-mode source fingerprint');
  }
}

module.exports.assertElectronBuildFingerprintsMatch = assertElectronBuildFingerprintsMatch;
module.exports.rendererEntryAssets = rendererEntryAssets;

function findSyntax(ts, node, matches) {
  return matches(node) ? node : ts.forEachChild(node, (child) => findSyntax(ts, child, matches));
}

function namedIdentifier(ts, node, name) {
  return node && ts.isIdentifier(node) && node.text === name;
}

function registersRendererTestMethods(ts, chunk) {
  const installer = chunk.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'installRendererTestBridge'
  );
  const exportsInstaller = chunk.statements.some(
    (node) =>
      ts.isExportDeclaration(node) &&
      !node.moduleSpecifier &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause) &&
      node.exportClause.elements.some(
        (binding) =>
          binding.name.text === 'installRendererTestBridge' &&
          (!binding.propertyName || binding.propertyName.text === binding.name.text)
      )
  );
  if (!installer?.body || !exportsInstaller) return false;

  const windowBindings = new Set(['window']);
  for (const statement of installer.body.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          namedIdentifier(ts, declaration.initializer, 'window')
        ) {
          windowBindings.add(declaration.name.text);
        }
      }
    }
    if (!ts.isExpressionStatement(statement)) continue;
    const assignment = statement.expression;
    if (
      !ts.isBinaryExpression(assignment) ||
      assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(assignment.left) ||
      assignment.left.name.text !== '__test' ||
      !ts.isIdentifier(assignment.left.expression) ||
      !windowBindings.has(assignment.left.expression.text)
    )
      continue;

    const value = assignment.right;
    if (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      namedIdentifier(ts, value.expression.expression, 'Object') &&
      value.expression.name.text === 'assign'
    ) {
      const methods = value.arguments[1];
      return (
        methods &&
        ts.isObjectLiteralExpression(methods) &&
        methods.properties.some(
          (property) =>
            ts.isMethodDeclaration(property) ||
            (ts.isPropertyAssignment(property) &&
              (ts.isArrowFunction(property.initializer) ||
                ts.isFunctionExpression(property.initializer)))
        )
      );
    }
  }
  return false;
}

function hasSplitRendererTestBridge(entryPath, source) {
  const startup = source.lastIndexOf('let testBridgeReady');
  if (startup < 0) return false;
  const ts = require('typescript');
  const boot = ts.createSourceFile(
    entryPath,
    source.slice(startup),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  const assignment = findSyntax(
    ts,
    boot,
    (node) =>
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      namedIdentifier(ts, node.left, 'testBridgeReady')
  );
  if (!assignment) return false;

  const registration = findSyntax(ts, assignment.right, (node) => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.name.text !== 'then'
    )
      return false;
    const callback = node.arguments[0];
    if (!callback || !ts.isArrowFunction(callback)) return false;
    const binding = callback.parameters[0]?.name;
    if (
      !binding ||
      !ts.isObjectBindingPattern(binding) ||
      !binding.elements.some(
        (element) =>
          !element.propertyName && namedIdentifier(ts, element.name, 'installRendererTestBridge')
      )
    )
      return false;
    const callsInstaller = (expression) =>
      ts.isCallExpression(expression) &&
      namedIdentifier(ts, expression.expression, 'installRendererTestBridge');
    return ts.isBlock(callback.body)
      ? callback.body.statements.some(
          (statement) => ts.isExpressionStatement(statement) && callsInstaller(statement.expression)
        )
      : callsInstaller(callback.body);
  });
  if (
    !registration ||
    !findSyntax(
      ts,
      boot,
      (node) =>
        ts.isAwaitExpression(node) && namedIdentifier(ts, node.expression, 'testBridgeReady')
    )
  )
    return false;

  const imported = findSyntax(
    ts,
    registration.expression.expression,
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      /^\.\/renderer-test-bridge-[\w-]+\.js$/u.test(node.arguments[0].text)
  );
  if (!imported) return false;

  const chunkPath = resolve(dirname(entryPath), imported.arguments[0].text);
  if (!existsSync(chunkPath) || !lstatSync(chunkPath).isFile()) return false;
  const chunk = ts.createSourceFile(
    chunkPath,
    readFileSync(chunkPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  return registersRendererTestMethods(ts, chunk);
}

function assertElectronTestBridgeBuild() {
  const entryAssets = rendererEntryAssets();

  if (entryAssets.length === 0) {
    throw new Error(
      'Electron renderer index.html does not reference a JavaScript entry asset.\n' +
        `  Renderer index: ${RENDERER_INDEX_HTML}\n` +
        'Run:\n  cd apps/desktop && npx electron-vite build --mode test'
    );
  }

  const bridgeAsset = entryAssets.find((file) => {
    const source = readFileSync(file, 'utf8');
    return source.includes('window.__test =') || hasSplitRendererTestBridge(file, source);
  });
  if (!bridgeAsset) {
    const staleBridgeAssets = globSync(RENDERER_ASSET_GLOB).filter((file) =>
      readFileSync(file, 'utf8').includes('window.__test =')
    );
    throw new Error(
      'Electron test bridge is missing from the renderer bundle.\n' +
        `  Referenced renderer entries: ${entryAssets.join(', ')}\n` +
        `  Stale bridge chunks ignored: ${staleBridgeAssets.join(', ') || 'none'}\n` +
        'Run:\n  cd apps/desktop && npx electron-vite build --mode test'
    );
  }

  assertTestModeBuildReceipt(
    existsSync(RENDERER_RELEASE_SOURCES)
      ? JSON.parse(readFileSync(RENDERER_RELEASE_SOURCES, 'utf8'))
      : null,
    RENDERER_RELEASE_SOURCES
  );
}

function assertTestModeBuildReceipt(receipt, receiptPath) {
  if (receipt?.policy !== 'internal') {
    throw new Error(
      'Electron build was not created with --mode test; E2E would launch without window.__test.\n' +
        `  Renderer receipt: ${receiptPath} (policy ${receipt?.policy ?? 'missing'})\n` +
        'Run:\n  cd apps/desktop && npx electron-vite build --mode test'
    );
  }
}

module.exports.assertTestModeBuildReceipt = assertTestModeBuildReceipt;
