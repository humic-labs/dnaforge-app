import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ElectronApplication, Page, TestInfo } from '@playwright/test';
import { test as base, expect, type ElectronTestFixtures } from '../electron-fixtures';

const controller = realpathSync(resolve(__dirname, '../../..'));
const phase = process.env.HISTORICAL_ACCEPTANCE_PHASE;
const execute = promisify(execFile);
const definitions = [
  {
    spec: 'e2e/electron/file-compatibility.e2e.ts',
    title: 'legacy attachment metadata survives native opening and process restart',
  },
  {
    spec: 'e2e/electron/file-compatibility.e2e.ts',
    title: 'renaming while an older projection is pending retains the current Registry revision',
  },
  {
    spec: 'e2e/electron/public-reference-frame.e2e.ts',
    title: 'public reference frame survives native DevPanel activation and reopen',
  },
] as const;

function git(args: string[], cwd = controller): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing historical acceptance input: ${name}`);
  return value;
}

function assertBuiltSource(repo: string, commit: string): void {
  expect(git(['rev-parse', 'HEAD'], repo)).toBe(commit);
  expect(git(['status', '--porcelain', '--untracked-files=normal'], repo)).toBe('');
  expect(
    JSON.parse(readFileSync(join(repo, 'apps/desktop/out/main/app-build-identity.json'), 'utf8'))
  ).toMatchObject({ kind: 'test', sourceCommit: commit, sourceModified: false });
}

function historicalSource(): { repo: string; commit: string } {
  return {
    repo: realpathSync(required('HISTORICAL_ACCEPTANCE_REPO')),
    commit: required('HISTORICAL_ACCEPTANCE_COMMIT'),
  };
}

async function assertRuntimeIdentity(app: ElectronApplication, page: Page): Promise<void> {
  const { repo, commit } = historicalSource();
  assertBuiltSource(repo, commit);
  const argv = await app.evaluate(() => process.argv);
  expect(argv).toContain(realpathSync(join(repo, 'apps/desktop/out/main/index.js')));
  expect(realpathSync(fileURLToPath(page.url()))).toBe(
    realpathSync(join(repo, 'apps/desktop/out/renderer/index.html'))
  );
}

export const historicalAcceptanceTest = phase
  ? base.extend<{ historicalRuntime: void }>({
      relaunchElectron: async ({ relaunchElectron }, use) => {
        const relaunch = (async (workspacePath?: string, mode?: string) => {
          if (mode) throw new Error('Historical cases use the ordinary page relaunch.');
          const window = await relaunchElectron(workspacePath, 'window');
          await assertRuntimeIdentity(window.app, window.page);
          return window.page;
        }) as ElectronTestFixtures['relaunchElectron'];
        await use(relaunch);
      },
      historicalRuntime: [
        async ({ page, electronApp }, use) => {
          if (phase !== 'before' && phase !== 'after')
            throw new Error('Historical acceptance phase must be before or after.');
          await assertRuntimeIdentity(electronApp, page);
          try {
            await use();
          } finally {
            const { repo, commit } = historicalSource();
            assertBuiltSource(repo, commit);
          }
        },
        { auto: true },
      ],
    })
  : base;

async function command(
  binary: string,
  args: string[],
  cwd: string,
  log: string,
  env = process.env,
  acceptFailure = false
) {
  try {
    const output = await execute(binary, args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    writeFileSync(log, output.stdout + output.stderr, { flag: 'wx' });
    return 0;
  } catch (cause) {
    const output = cause as Error & { stdout?: string; stderr?: string; code?: number };
    writeFileSync(log, `${output.stdout ?? ''}${output.stderr ?? ''}\n${output.message}\n`, {
      flag: 'wx',
    });
    if (acceptFailure && Number.isInteger(output.code)) return output.code!;
    throw new Error(`Historical acceptance command failed; retained output: ${log}`, { cause });
  }
}

function linkDependencies(repo: string): void {
  const manifests = git(['ls-files', ':(glob)**/package.json'], repo).split('\n').filter(Boolean);
  const workspaces = new Map<string, string>();
  for (const manifest of manifests) {
    const metadata = JSON.parse(readFileSync(join(repo, manifest), 'utf8'));
    if (typeof metadata.name === 'string')
      workspaces.set(metadata.name, join(repo, manifest.slice(0, -'/package.json'.length)));
  }
  for (const directory of [
    '.',
    ...manifests.map((file) => file.slice(0, -'/package.json'.length)),
  ]) {
    const installed = join(controller, directory, 'node_modules');
    if (!existsSync(installed)) continue;
    const target = join(repo, directory, 'node_modules');
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(installed)) {
      if (
        entry.startsWith('@') &&
        [...workspaces.keys()].some((name) => name.startsWith(`${entry}/`))
      ) {
        mkdirSync(join(target, entry), { recursive: true });
        for (const child of readdirSync(join(installed, entry))) {
          const destination = join(target, entry, child);
          if (!existsSync(destination))
            symlinkSync(
              workspaces.get(`${entry}/${child}`) ?? join(installed, entry, child),
              destination
            );
        }
      } else if (!existsSync(join(target, entry))) {
        symlinkSync(workspaces.get(entry) ?? join(installed, entry), join(target, entry));
      }
    }
  }
  const helpers = 'apps/desktop/resources/helpers';
  for (const entry of readdirSync(join(controller, helpers))) {
    const destination = join(repo, helpers, entry);
    if (!existsSync(destination)) symlinkSync(join(controller, helpers, entry), destination);
  }
  symlinkSync(
    realpathSync(join(controller, 'apps/api/.venv')),
    join(repo, 'apps/api/.venv'),
    'dir'
  );
}

async function prepareSource(commit: string, repo: string, label: string, info: TestInfo) {
  const env = {
    ...process.env,
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
    SSH_ASKPASS_REQUIRE: 'never',
    DNAFORGE_BACKGROUND_WINDOW: '1',
    NODE_OPTIONS: '--max-old-space-size=4096',
  };
  try {
    git(['cat-file', '-e', `${commit}^{commit}`]);
  } catch {
    await command(
      'git',
      ['fetch', '--no-tags', 'origin', commit],
      controller,
      info.outputPath(`${label}-fetch.log`),
      env
    );
  }
  expect(
    git([
      'diff',
      '--name-only',
      commit,
      'HEAD',
      '--',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      '.npmrc',
      '.nvmrc',
    ])
  ).toBe('');
  const manifests = git([
    'diff',
    '--name-only',
    commit,
    'HEAD',
    '--',
    'package.json',
    ':(glob)**/package.json',
  ])
    .split('\n')
    .filter(Boolean);
  for (const file of manifests) {
    const { scripts: sourceScripts, ...sourceMetadata } = JSON.parse(
      git(['show', `${commit}:${file}`])
    );
    const { scripts: currentScripts, ...currentMetadata } = JSON.parse(
      git(['show', `HEAD:${file}`])
    );
    expect(sourceMetadata).toEqual(currentMetadata);
    expect(sourceScripts?.['build:e2e']).toBe(currentScripts?.['build:e2e']);
  }
  await command(
    'git',
    ['worktree', 'add', '--detach', repo, commit],
    controller,
    info.outputPath(`${label}-checkout.log`),
    { ...env, GIT_LFS_SKIP_SMUDGE: '1' }
  );
  linkDependencies(repo);
  await command(
    'pnpm',
    ['--dir', 'apps/desktop', 'run', 'build:e2e'],
    repo,
    info.outputPath(`${label}-build.log`),
    env
  );
  await command(
    process.execPath,
    ['-e', 'require(process.argv[1])()', join(repo, 'e2e/electron/check-build.cjs')],
    repo,
    info.outputPath(`${label}-build-guard.log`),
    env
  );
  assertBuiltSource(repo, commit);
}

type Result = {
  status: string;
  retry: number;
  errors?: Array<{ message?: string; location?: { file: string; line: number } }>;
  attachments: Array<{ name: string; body?: string; path?: string; contentType: string }>;
};
type Suite = {
  suites?: Suite[];
  specs?: Array<{ title: string; tests: Array<{ results: Result[] }> }>;
};

function caseResults(suite: Suite): Array<{ title: string; result: Result }> {
  return [
    ...(suite.specs ?? []).flatMap((spec) =>
      spec.tests.flatMap((test) => {
        expect(test.results).toHaveLength(1);
        return [{ title: spec.title, result: test.results[0] }];
      })
    ),
    ...(suite.suites ?? []).flatMap(caseResults),
  ];
}

function attachment(result: Result, name: string) {
  const item = result.attachments.find((candidate) => candidate.name === name);
  if (!item) throw new Error(`Missing actual native attachment: ${name}`);
  const bytes = item.body ? Buffer.from(item.body, 'base64') : readFileSync(item.path!);
  return JSON.parse(bytes.toString('utf8'));
}

export function registerHistoricalAcceptance(): void {
  base.describe.configure({ retries: 0 });
  base.skip(
    !process.env.HISTORICAL_BEFORE_COMMIT || !process.env.HISTORICAL_AFTER_COMMIT,
    'Set HISTORICAL_BEFORE_COMMIT and HISTORICAL_AFTER_COMMIT to the sources before and after the fixes.'
  );
  base(
    'regression specs fail on the source before the fixes and pass after them',
    async ({ baseURL: _baseURL }, info) => {
      base.setTimeout(35 * 60_000);
      expect(process.platform).toBe('linux');
      const beforeCommit = required('HISTORICAL_BEFORE_COMMIT');
      const afterCommit = required('HISTORICAL_AFTER_COMMIT');
      expect(git(['status', '--porcelain', '--untracked-files=normal'])).toBe('');
      const controllerCommit = git(['rev-parse', 'HEAD']);
      const specs = [...new Set(definitions.map((item) => item.spec))];
      const directory = info.outputPath('sources');
      mkdirSync(directory, { recursive: true });
      const before = join(directory, 'before');
      const after = join(directory, 'after');
      await prepareSource(beforeCommit, before, 'before', info);
      await prepareSource(afterCommit, after, 'after', info);
      for (const [runPhase, repo, commit] of [
        ['before', before, beforeCommit],
        ['after', after, afterCommit],
      ] as const) {
        const report = info.outputPath(`${runPhase}-results.json`);
        const exitCode = await command(
          process.execPath,
          [
            join(controller, 'node_modules/@playwright/test/cli.js'),
            'test',
            ...specs,
            '--config',
            'e2e/electron/playwright.config.ts',
            '--workers=1',
            '--retries=0',
            '--trace=on',
            '--reporter=line,json',
            '--output',
            info.outputPath(runPhase),
          ],
          controller,
          info.outputPath(`${runPhase}-console.log`),
          {
            ...process.env,
            DNAFORGE_BACKGROUND_WINDOW: '1',
            DNAFORGE_E2E_ISOLATED_MAIN: join(repo, 'apps/desktop/out/main/index.js'),
            PLAYWRIGHT_JSON_OUTPUT_FILE: report,
            HISTORICAL_ACCEPTANCE_PHASE: runPhase,
            HISTORICAL_ACCEPTANCE_REPO: repo,
            HISTORICAL_ACCEPTANCE_COMMIT: commit,
          },
          true
        );
        const results = caseResults(JSON.parse(readFileSync(report, 'utf8')));
        expect(results.map((item) => item.title).sort()).toEqual(
          definitions.map((item) => item.title).sort()
        );
        for (const item of results) {
          expect(item.result.retry).toBe(0);
          expect(['passed', 'failed']).toContain(item.result.status);
        }
        assertBuiltSource(repo, commit);
        if (runPhase === 'after') {
          expect(exitCode).toBe(0);
          for (const item of results) expect(item.result.status).toBe('passed');
        } else {
          expect(exitCode).toBe(1);
          const metadata = results.find((item) => item.title === definitions[0].title)!.result;
          expect(metadata.status).toBe('failed');
          const migrated = attachment(metadata, 'native-migrated-package');
          const original = attachment(metadata, 'original-package-contract');
          expect(migrated.members).not.toEqual(original.expectedMembers);
          expect(migrated.members[0].extensions).toBeUndefined();
          const frame = results.find((item) => item.title === definitions[2].title)!.result;
          expect(frame.status).toBe('failed');
          expect(attachment(frame, 'cdsExtensionIncompleteCdsScenario-native-action')).toEqual({
            ok: false,
            error: 'pUC19 fixture no longer has the AmpR CDS this scenario clips.',
          });
        }
      }
      expect(git(['rev-parse', 'HEAD'])).toBe(controllerCommit);
      expect(git(['status', '--porcelain', '--untracked-files=normal'])).toBe('');
    }
  );
}
