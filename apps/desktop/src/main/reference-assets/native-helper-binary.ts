import { constants as fsConstants, existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type NativeHelperName =
  | 'dna-indexer'
  | 'dna-coverage'
  | 'dna-assembly'
  | 'dna-process-guardian';

export function helperPlatformSuffix(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'aarch64')) {
    return 'aarch64-apple-darwin';
  }
  if (platform === 'darwin' && (arch === 'x64' || arch === 'x86_64')) {
    return 'x86_64-apple-darwin';
  }
  if (platform === 'linux' && (arch === 'arm64' || arch === 'aarch64')) {
    return 'aarch64-unknown-linux-musl';
  }
  if (platform === 'linux' && (arch === 'x64' || arch === 'x86_64')) {
    return 'x86_64-unknown-linux-musl';
  }
  if (platform === 'win32' && (arch === 'x64' || arch === 'x86_64' || arch === 'amd64')) {
    return 'x86_64-pc-windows-msvc';
  }
  if (platform === 'win32' && (arch === 'arm64' || arch === 'aarch64')) {
    return 'aarch64-pc-windows-msvc';
  }
  throw new Error(`Native helpers are unsupported on ${platform}/${arch}.`);
}

export function helperExecutableName(
  helperName: NativeHelperName,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const suffix = helperPlatformSuffix(platform, arch);
  const extension = platform === 'win32' ? '.exe' : '';
  return `${helperName}-${suffix}${extension}`;
}

export function unsuffixedHelperBinaryName(
  helperName: NativeHelperName,
  platform: NodeJS.Platform = process.platform
): string {
  return platform === 'win32' ? `${helperName}.exe` : helperName;
}

export interface NativeHelperSearchInput {
  readonly helperName: NativeHelperName;
  readonly envVar: string;
  readonly explicitPath?: string;
  readonly configuredPath?: string;
  readonly repoRoot?: string;
  readonly helpersDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function resolveNativeHelperCandidates(input: NativeHelperSearchInput): string[] {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const explicit = input.explicitPath?.trim() || input.configuredPath?.trim() || env[input.envVar]?.trim();
  if (explicit) {
    return [resolve(explicit)];
  }
  const helperName = helperExecutableName(input.helperName, platform, arch);
  const unsuffixed = unsuffixedHelperBinaryName(input.helperName, platform);
  const candidates: string[] = [];
  const helpersDir = input.helpersDir?.trim() || env.DNAFORGE_HELPERS_DIR?.trim();
  if (helpersDir) {
    candidates.push(resolve(helpersDir, helperName));
  }
  if (input.repoRoot) {
    candidates.push(resolve(input.repoRoot, 'apps/desktop/resources/helpers', helperName));
    candidates.push(resolve(input.repoRoot, 'target/release', unsuffixed));
    candidates.push(resolve(input.repoRoot, 'target/debug', unsuffixed));
  }
  return candidates;
}

export async function findExecutableNativeHelper(input: NativeHelperSearchInput): Promise<string> {
  const candidates = resolveNativeHelperCandidates(input);
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {}
  }
  throw new Error(
    `${input.helperName} executable not found. Searched: ${candidates.join(', ')}`
  );
}

export function findBuiltNativeHelperSync(
  helperName: NativeHelperName,
  repoRoot: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const name = unsuffixedHelperBinaryName(helperName, platform);
  for (const profile of ['release', 'debug'] as const) {
    const candidate = join(repoRoot, 'target', profile, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface ParsedHelperSchemaVersion {
  readonly schemaVersion: number;
  readonly raw: string;
}

export function parseHelperSchemaVersion(stdout: string): ParsedHelperSchemaVersion | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { schema_version?: unknown };
      if (
        typeof parsed.schema_version === 'number' &&
        Number.isSafeInteger(parsed.schema_version) &&
        parsed.schema_version > 0
      ) {
        return { schemaVersion: parsed.schema_version, raw: trimmed };
      }
    } catch {
      return null;
    }
  }
  const match = /\bschema\s+(\d+)\b/.exec(trimmed);
  if (!match?.[1]) return null;
  const schemaVersion = Number(match[1]);
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) return null;
  return { schemaVersion, raw: trimmed };
}
