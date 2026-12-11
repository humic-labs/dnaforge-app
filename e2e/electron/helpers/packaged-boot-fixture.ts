import { expect } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createTestWorkspace } from '../fixtures/git-workspace';

export function createPackagedBootFixture(
  name: string,
  schema: string,
  requireBuildIdentity: boolean
) {
  const executablePath = process.env.DNAFORGE_PACKAGED_APP_EXECUTABLE;
  const authorityPath = process.env.DNAFORGE_PACKAGED_REPLAY_AUTHORITY;
  const source = process.env.DNAFORGE_EXPECTED_APPLICATION_SOURCE;
  const version = process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION;
  if (
    !executablePath ||
    !existsSync(executablePath) ||
    !authorityPath ||
    (requireBuildIdentity && (!source || !version))
  ) {
    throw new Error(
      requireBuildIdentity
        ? 'Exact packaged executable, source, version and scoped authority are required'
        : 'Exact packaged executable and scoped maintainer authority are required'
    );
  }
  if (requireBuildIdentity) expect(source).toMatch(/^[0-9a-f]{40}$/);
  const authority: NodeJS.ProcessEnv = JSON.parse(readFileSync(authorityPath, 'utf8'));
  expect(authority.DNAFORGE_TELEMETRY_ACTOR).toBe('maintainer');
  expect(authority.TELEMETRY_ACTOR_ASSERTION_PRIVATE_KEY).toBeUndefined();
  expect(authority.DNAFORGE_TELEMETRY_CANARY_ID).toBeUndefined();

  const root = join(homedir(), '.waypoint-test');
  mkdirSync(root, { recursive: true });
  const profile = mkdtempSync(join(root, name + '-'));
  writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
  const workspace = createTestWorkspace({ name, fixture: 'smallCircular' });
  const report: Record<string, unknown> = {
    schema,
    verdict: 'pending',
    applicationSource: source,
    appVersion: version,
    platformFamily: (
      { darwin: 'macos', win32: 'windows', linux: 'linux' } as Record<string, string>
    )[process.platform],
    actor: 'maintainer',
  };
  return {
    profile,
    version,
    report,
    launchOptions(proxyUrl: string) {
      return {
        executablePath,
        args: [`--workspace=${workspace.dir}`, `--user-data-dir=${profile}`],
        env: { ...authority, DNAFORGE_BACKGROUND_WINDOW: '1', DIAGNOSTICS_URL: proxyUrl },
        timeoutMs: 60_000,
      };
    },
    pending(requireArray = false): Array<Record<string, unknown>> {
      return ['pending-diagnostics.json', 'pending-diagnostics.inflight.json'].flatMap((name) => {
        try {
          const value = JSON.parse(readFileSync(join(profile, name), 'utf8'));
          if (requireArray && !Array.isArray(value))
            throw new Error('Diagnostic queue is not an array');
          return value;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw error;
        }
      });
    },
    cleanup() {
      workspace.cleanup();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
