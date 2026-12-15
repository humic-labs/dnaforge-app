import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const nodeRequire = createRequire(__filename);

interface PlaywrightFfmpegDependencies {
  executablePath: () => string | undefined;
  exists: (path: string) => boolean;
  install: () => void;
}

const defaultDependencies: PlaywrightFfmpegDependencies = {
  executablePath: () => {
    const { registry } = nodeRequire('playwright-core/lib/server/registry/index');
    return registry.findExecutable('ffmpeg').executablePath();
  },
  exists: existsSync,
  install: () => {
    let cli: string;
    try {
      cli = nodeRequire.resolve('playwright/cli');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
      cli = nodeRequire.resolve(
        join(dirname(nodeRequire.resolve('playwright/package.json')), 'cli.js')
      );
    }
    const first = installPlaywrightFfmpeg(cli, process.env);
    if (first.status === 0) return;
    const output = `${first.stdout ?? ''}\n${first.stderr ?? ''}`;
    const fallback = playwrightFfmpegFallbackEnv(output, process.env);
    process.stderr.write(output);
    if (!fallback) {
      throw new Error(`Playwright ffmpeg installation failed with exit status ${first.status}`, {
        cause: first.error,
      });
    }
    const second = installPlaywrightFfmpeg(cli, fallback);
    if (second.status !== 0) {
      process.stderr.write(`${second.stdout ?? ''}\n${second.stderr ?? ''}`);
      throw new Error(`Playwright ffmpeg installation failed with exit status ${second.status}`, {
        cause: second.error,
      });
    }
  },
};

function installPlaywrightFfmpeg(cli: string, env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [cli, 'install', 'ffmpeg'], {
    env,
    encoding: 'utf8',
  });
}

export function playwrightFfmpegFallbackEnv(
  output: string,
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv | undefined {
  if (!output.includes('does not support')) return undefined;
  const fallback =
    process.platform !== 'linux'
      ? undefined
      : process.arch === 'arm64'
        ? 'ubuntu24.04-arm64'
        : 'ubuntu24.04-x64';
  if (!fallback || env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE === fallback) return undefined;
  return { ...env, PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: fallback };
}

export function ensurePlaywrightFfmpegInstalled(
  deps: PlaywrightFfmpegDependencies = defaultDependencies
): void {
  const executablePath = deps.executablePath();
  if (executablePath && deps.exists(executablePath)) return;
  deps.install();
}
