const RENDERER_PRODUCTION_PATH = '^apps/desktop/src/(?!(?:main|preload)(?:/|$)).+';
const PRELOAD_FORBIDDEN_RENDERER_PATH = '^apps/desktop/src/(?!(?:main|preload|shared)(?:/|$)).+';
const NON_RENDERER_OR_TEST_PATH =
  '^apps/desktop/src/(?:services/file-scanner|db/scan-workspace-shape)\\.ts$|^apps/desktop/src/test/|(?:^|/)(?:__tests__|tests|fixtures)/|\\.(?:test|spec)\\.';
const NON_RENDERER_TEST_OR_IPC_OWNER_PATH = `${NON_RENDERER_OR_TEST_PATH}|^apps/desktop/src/shared/ipc-contract\\.(?:[cm]?[jt]s)$`;

module.exports = {
  forbidden: [
    {
      name: 'no-renderer-to-main',
      severity: 'error',
      comment:
        'Renderer runs in sandboxed Chromium and must not import Electron main-process modules. Use window.electronAPI via typed IPC.',
      from: {
        path: RENDERER_PRODUCTION_PATH,
        pathNot: NON_RENDERER_OR_TEST_PATH,
      },
      to: { path: '^apps/desktop/src/main/' },
    },
    {
      name: 'no-node-in-renderer',
      severity: 'error',
      comment:
        'Renderer runs in sandboxed Chromium without Node.js built-ins. Use the platform bridge instead.',
      from: {
        path: RENDERER_PRODUCTION_PATH,
        pathNot: NON_RENDERER_OR_TEST_PATH,
      },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'no-native-module-in-renderer',
      severity: 'error',
      comment:
        'Renderer cannot load native Node addons. Route database access through Electron main and typed IPC.',
      from: {
        path: RENDERER_PRODUCTION_PATH,
        pathNot: NON_RENDERER_OR_TEST_PATH,
      },
      to: {
        path: '^better-sqlite3$',
        dependencyTypes: [
          'npm',
          'npm-dev',
          'npm-optional',
          'npm-peer',
          'npm-no-pkg',
          'npm-unknown',
          'unknown',
          'undetermined',
        ],
      },
    },
    {
      name: 'no-electron-runtime-in-renderer',
      severity: 'error',
      comment:
        'Renderer modules must not load the Electron npm runtime. Use import type for contracts and window.electronAPI at runtime.',
      from: {
        path: RENDERER_PRODUCTION_PATH,
        pathNot: NON_RENDERER_TEST_OR_IPC_OWNER_PATH,
      },
      to: {
        path: '^electron$',
        dependencyTypes: [
          'npm',
          'npm-dev',
          'npm-optional',
          'npm-peer',
          'npm-no-pkg',
          'npm-unknown',
          'unknown',
          'undetermined',
        ],
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'no-runtime-ipc-contract-in-renderer',
      severity: 'error',
      comment:
        'Renderer modules may import only types from shared/ipc-contract so Electron runtime code is never pulled into the renderer bundle.',
      from: {
        path: RENDERER_PRODUCTION_PATH,
        pathNot: NON_RENDERER_OR_TEST_PATH,
      },
      to: {
        path: '^apps/desktop/src/shared/ipc-contract\\.(?:[cm]?[jt]s)$',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'no-preload-to-renderer',
      severity: 'error',
      comment:
        'Preload runs before renderer code mounts and must not import renderer modules. Expose APIs through contextBridge.',
      from: { path: '^apps/desktop/src/preload/' },
      to: {
        path: PRELOAD_FORBIDDEN_RENDERER_PATH,
      },
    },
    {
      name: 'no-preload-to-main',
      severity: 'error',
      comment:
        'Preload is a restricted bundle and must not import privileged main-process modules. Share types via src/shared and cross the boundary via IPC.',
      from: { path: '^apps/desktop/src/preload/' },
      to: { path: '^apps/desktop/src/main/' },
    },
    {
      name: 'no-cross-feature-import',
      severity: 'error',
      comment:
        'Features may depend on another feature only through its index.ts, public.ts, or public/** surface. Internals stay private.',
      from: {
        path: '^apps/desktop/src/features/([^/]+)',
        pathNot: NON_RENDERER_OR_TEST_PATH,
      },
      to: {
        path: '^apps/desktop/src/features/([^/]+)',
        pathNot:
          'apps/desktop/src/features/$1(?:/|$)|^apps/desktop/src/features/[^/]+/(?:index|public)\\.[cm]?[jt]sx?$|^apps/desktop/src/features/[^/]+/public/',
      },
    },
    {
      name: 'no-core-to-features',
      severity: 'error',
      comment:
        'Core packages sit below feature packages. Shared symbols needed by core belong in packages/core/*.',
      from: { path: '^packages/core/' },
      to: { path: '^packages/features/' },
    },
    {
      name: 'no-package-to-apps',
      severity: 'error',
      comment:
        'Packages must never import application code under apps/*. Extract shared primitives into packages/*.',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'no-circular-dependencies',
      severity: 'error',
      comment:
        'Circular imports make module initialization order implicit and can cause runtime crashes.',
      from: {
        path: '^(apps|packages)/',
        pathNot: NON_RENDERER_OR_TEST_PATH,
      },
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules/(?!@waypoint/|\\.pnpm/)',
    },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
  },
};
