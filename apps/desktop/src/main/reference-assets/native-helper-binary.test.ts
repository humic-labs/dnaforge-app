// @vitest-environment node

import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  helperExecutableName,
  helperPlatformSuffix,
  parseHelperSchemaVersion,
  resolveNativeHelperCandidates,
} from './native-helper-binary';

describe('native-helper-binary', () => {
  it('maps every supported platform and architecture consistently', () => {
    expect(helperPlatformSuffix('darwin', 'arm64')).toBe('aarch64-apple-darwin');
    expect(helperPlatformSuffix('darwin', 'x64')).toBe('x86_64-apple-darwin');
    expect(helperPlatformSuffix('linux', 'arm64')).toBe('aarch64-unknown-linux-musl');
    expect(helperPlatformSuffix('linux', 'x64')).toBe('x86_64-unknown-linux-musl');
    expect(helperPlatformSuffix('win32', 'x64')).toBe('x86_64-pc-windows-msvc');
    expect(helperPlatformSuffix('win32', 'arm64')).toBe('aarch64-pc-windows-msvc');
    expect(helperExecutableName('dna-indexer', 'win32', 'arm64')).toBe(
      'dna-indexer-aarch64-pc-windows-msvc.exe'
    );
  });

  it('orders explicit, env, helpers dir, resources, release, and debug candidates deterministically', () => {
    expect(
      resolveNativeHelperCandidates({
        helperName: 'dna-indexer',
        envVar: 'DNA_INDEXER_PATH',
        explicitPath: '/custom/dna-indexer',
        repoRoot: '/repo',
        platform: 'linux',
        arch: 'arm64',
        env: { DNA_INDEXER_PATH: '/env/dna-indexer', DNAFORGE_HELPERS_DIR: '/helpers' },
      })
    ).toEqual([resolve('/custom/dna-indexer')]);

    expect(
      resolveNativeHelperCandidates({
        helperName: 'dna-indexer',
        envVar: 'DNA_INDEXER_PATH',
        repoRoot: '/repo',
        platform: 'linux',
        arch: 'arm64',
        env: { DNAFORGE_HELPERS_DIR: '/helpers' },
      })
    ).toEqual([
      resolve('/helpers/dna-indexer-aarch64-unknown-linux-musl'),
      resolve('/repo/apps/desktop/resources/helpers/dna-indexer-aarch64-unknown-linux-musl'),
      resolve('/repo/target/release/dna-indexer'),
      resolve('/repo/target/debug/dna-indexer'),
    ]);
  });

  it('parses both unified JSON schema-version output and legacy text version output', () => {
    expect(
      parseHelperSchemaVersion('{"name":"dna-indexer","version":"0.1.0","schema_version":2}\n')
    ).toEqual({
      schemaVersion: 2,
      raw: '{"name":"dna-indexer","version":"0.1.0","schema_version":2}',
    });
    expect(parseHelperSchemaVersion('dna-indexer 0.1.0 schema 2\n')).toEqual({
      schemaVersion: 2,
      raw: 'dna-indexer 0.1.0 schema 2',
    });
    expect(parseHelperSchemaVersion('unexpected')).toBeNull();
  });
});
