import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const security = resolve(__dirname, '../../../../resources/claude-credential-store/security');

describe('Claude file credential store', () => {
  it.each([
    [['find-generic-password', '-a', 'someone', '-w', '-s', 'Claude Code-credentials'], ''],
    [['delete-generic-password', '-a', 'someone', '-s', 'Claude Code-credentials'], ''],
    [['-i'], 'add-generic-password -U -a "someone" -s "Claude Code-credentials" -X "00"\n'],
  ])('reports no Claude Code Keychain item for %j', (args, input) => {
    const result = spawnSync(security, args, { input, encoding: 'utf8', timeout: 10_000 });

    expect(result.status).toBe(44);
    expect(result.stderr).toContain('could not be found in the keychain');
  });
});
