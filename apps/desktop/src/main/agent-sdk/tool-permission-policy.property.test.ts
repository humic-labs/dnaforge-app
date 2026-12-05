import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';

vi.mock('../config', () => ({
  getApiUrl: () => 'http://127.0.0.1:1',
}));

import {
  canonicalizePath,
  classifyShellCommand,
  classifyToolCall,
  extractReadOnlyGitSubcommand,
} from './tool-permission-policy';
import { describeToolCallForConfirmation } from './destructive-file-guard';
import { IN_APP_CHAT_AGENT_IDENTITY, mintInAppChatGrant } from '../agent-grants';
import { createNativeAgentGrantAuthorizer } from '../agent-grant-authority';

const segArb = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,10}$/);

const rawPathArb = fc
  .record({
    segs: fc.array(segArb, { minLength: 1, maxLength: 4 }),
    insertDot: fc.boolean(),
    insertDotDot: fc.boolean(),
    doubleSlash: fc.boolean(),
  })
  .map(({ segs, insertDot, insertDotDot, doubleSlash }) => {
    const parts = ['tmp', 'pbt-nonexistent-root', ...segs];
    if (insertDot) parts.splice(2, 0, '.');
    if (insertDotDot) parts.splice(parts.length, 0, 'discarded', '..');
    const sep = doubleSlash ? '//' : '/';
    return `/${parts.join(sep)}`;
  });

describe('tool-permission-policy properties', () => {
  it('canonicalizePath is idempotent and removes dot segments and redundant separators', () => {
    fc.assert(
      fc.property(rawPathArb, (inputPath) => {
        const once = canonicalizePath(inputPath);
        const twice = canonicalizePath(once);
        expect(twice).toBe(once);
        expect(once.startsWith('/')).toBe(true);
        expect(once.includes('//')).toBe(false);
        const parts = once.split('/');
        expect(parts).not.toContain('.');
        expect(parts).not.toContain('..');
      }),
      { numRuns: 100 }
    );
  });

  it('classifyShellCommand never classifies metacharacter-chained or redirected mutating/destructive commands as read-only', () => {
    const readOnlyPrefixArb = fc.constantFrom(
      'ls -la',
      'cat README.md',
      'pwd',
      'git status',
      'rg pattern src',
      'head -n 5 file.txt'
    );
    const chainOpArb = fc.constantFrom(';', '&&', '||', '|');
    const dangerousCmdArb = fc.constantFrom(
      'rm -rf /tmp/x',
      'rm file.txt',
      'mv a b',
      'cp a b',
      'chmod 777 a',
      'dd if=/dev/zero of=out.bin',
      'git push --force origin main',
      'git reset --hard HEAD~1',
      'truncate -s 0 file.txt',
      'sed -i s/a/b/ file.txt',
      'mkdir newdir',
      'touch newfile'
    );

    fc.assert(
      fc.property(readOnlyPrefixArb, chainOpArb, dangerousCmdArb, (prefix, op, danger) => {
        const chained = `${prefix} ${op} ${danger}`;
        const result = classifyShellCommand(chained);
        expect(result.risk).not.toBe('read-only');
      }),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        readOnlyPrefixArb,
        dangerousCmdArb,
        fc.constantFrom('dollar', 'backtick', 'redirect', 'append'),
        segArb,
        (prefix, danger, mode, target) => {
          const command =
            mode === 'dollar'
              ? `${prefix} $(${danger})`
              : mode === 'backtick'
                ? `${prefix} \`${danger}\``
                : mode === 'redirect'
                  ? `${prefix} > ${target}.txt`
                  : `${prefix} >> ${target}.txt`;
          const result = classifyShellCommand(command);
          expect(result.risk).not.toBe('read-only');
          if (mode === 'redirect' || mode === 'append') {
            expect(result.risk).toBe('destructive');
          }
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        fc.constantFrom(
          'rm -f file',
          'rmdir dir',
          'unlink file',
          'shred file',
          'mv src dst',
          'cp src dst',
          'dd if=a of=b',
          'sed -i s/x/y/ f',
          'git reset --hard',
          'git clean -fd',
          'git checkout -- file',
          'git restore file',
          'git branch -D feat'
        ),
        (cmd) => {
          expect(classifyShellCommand(cmd).risk).toBe('destructive');
        }
      ),
      { numRuns: 50 }
    );
  });

  it('extractReadOnlyGitSubcommand accepts safe read-only git invocations and rejects mutating flags and subcommands', () => {
    const safeSubArb = fc.constantFrom(
      'status',
      'diff',
      'log',
      'show',
      'rev-parse',
      'ls-files',
      'grep'
    );
    const unsafeSubArb = fc.constantFrom(
      'push',
      'reset',
      'clean',
      'checkout',
      'commit',
      'rebase',
      'merge',
      'restore',
      'apply',
      'stash'
    );
    const mutatingGlobalOrTrailingFlagArb = fc.constantFrom(
      ['-c', 'core.fsmonitor=evil'],
      ['--config-env=core.pager=evil'],
      ['--ext-diff'],
      ['--textconv'],
      ['--output=/tmp/out']
    );

    fc.assert(
      fc.property(
        safeSubArb,
        fc.option(segArb, { nil: null }),
        (sub, repoDir) => {
          const words = repoDir ? ['git', '-C', `/tmp/${repoDir}`, sub] : ['git', sub];
          expect(extractReadOnlyGitSubcommand(words)).toBe(sub);
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        unsafeSubArb,
        fc.option(segArb, { nil: null }),
        (sub, repoDir) => {
          const words = repoDir ? ['git', '-C', `/tmp/${repoDir}`, sub] : ['git', sub];
          expect(extractReadOnlyGitSubcommand(words)).toBeNull();
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        safeSubArb,
        mutatingGlobalOrTrailingFlagArb,
        fc.boolean(),
        (sub, badFlags, beforeSub) => {
          const words = beforeSub
            ? ['git', '-C', '/tmp/repo', ...badFlags, sub]
            : ['git', '-C', '/tmp/repo', sub, ...badFlags];
          expect(extractReadOnlyGitSubcommand(words)).toBeNull();
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        fc.constantFrom('-d', '-D', '-m', '-M', '-c', '-C', '-f', '--delete', '--force', 'new-branch'),
        (branchArg) => {
          expect(extractReadOnlyGitSubcommand(['git', 'branch', branchArg])).toBeNull();
        }
      ),
      { numRuns: 40 }
    );
  });

  it('classifyToolCall never auto-approves writes/moves/deletes outside workspace or scratch roots', () => {
    const userRoot = '/tmp/pbt-ws-owner-root';
    const scratchRoot = '/tmp/pbt-ws-scratch-root';

    fc.assert(
      fc.property(
        fc.constantFrom('Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Move', 'Delete'),
        segArb,
        fc.constantFrom('outside', 'sibling-prefix', 'traversal-escape'),
        (toolName, filename, escapeKind) => {
          const targetPath =
            escapeKind === 'outside'
              ? `/tmp/pbt-outside-other/${filename}.gb`
              : escapeKind === 'sibling-prefix'
                ? `${userRoot}-evil/${filename}.gb`
                : `${userRoot}/sub/../../pbt-escaped/${filename}.gb`;

          const input =
            toolName === 'NotebookEdit'
              ? { notebook_path: targetPath }
              : toolName === 'Move'
                ? { source_path: `${scratchRoot}/${filename}.gb`, destination_path: targetPath }
                : toolName === 'Delete'
                  ? { path: targetPath }
                  : { file_path: targetPath };

          const verdict = classifyToolCall({
            toolName,
            input,
            cwd: userRoot,
            userRoots: [userRoot],
            scratchRoot,
          });
          expect(verdict).toBe('confirm-destructive-user-file');

          const described = describeToolCallForConfirmation(toolName, input, userRoot);
          expect(described.toolName).toBe(toolName);
          expect(described.operation.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        fc.constantFrom('Write', 'Edit', 'Move', 'Delete'),
        segArb,
        (toolName, filename) => {
          const inScratch = `${scratchRoot}/${filename}.gb`;
          const input =
            toolName === 'Move'
              ? { source_path: inScratch, destination_path: `${scratchRoot}/moved-${filename}.gb` }
              : toolName === 'Delete'
                ? { path: inScratch }
                : { file_path: inScratch };

          expect(
            classifyToolCall({
              toolName,
              input,
              cwd: userRoot,
              userRoots: [userRoot],
              scratchRoot,
              askBeforeWrites: true,
            })
          ).toBe('confirm-destructive-user-file');
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('mintInAppChatGrant and createNativeAgentGrantAuthorizer fail-closed properties', () => {
  const capArb = fc.constantFrom(
    'workspace.read',
    'workspace.write',
    'lims.read',
    'lims.write',
    'sequence.edit',
    'compute.run'
  );

  function jsonFetch(body: unknown, status = 200): typeof fetch {
    return (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
  }

  it('mintInAppChatGrant generates unique tokens and clones capabilities safely', () => {
    const seenTokens = new Set<string>();
    fc.assert(
      fc.property(fc.array(capArb, { minLength: 1, maxLength: 4 }), (caps) => {
        const original = [...caps];
        const grant = mintInAppChatGrant({ capabilities: original });
        expect(grant.agentIdentityId).toBe(IN_APP_CHAT_AGENT_IDENTITY);
        expect(grant.sessionToken.length).toBeGreaterThanOrEqual(32);
        expect(seenTokens.has(grant.sessionToken)).toBe(false);
        seenTokens.add(grant.sessionToken);
        original.push('mutated.cap');
        expect(grant.capabilities).toEqual(caps);
      }),
      { numRuns: 60 }
    );
  });

  it('createNativeAgentGrantAuthorizer allows valid active grants and fails closed on expired, revoked, missing, insufficient, or tampered snapshots', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^grant-[a-z0-9]{4,12}$/),
        fc.uniqueArray(capArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom(
          'valid',
          'expired',
          'invalid-expiry',
          'revoked',
          'wrong-id',
          'missing-scope-caller',
          'missing-scope-server',
          'tampered-snapshot',
          'empty-identity'
        ),
        async (grantId, requiredCaps, scenario) => {
          const futureIso = new Date(Date.now() + 600_000).toISOString();
          const pastIso = new Date(Date.now() - 60_000).toISOString();

          const serverGrant = {
            id: scenario === 'wrong-id' ? `${grantId}-other` : grantId,
            scopes:
              scenario === 'missing-scope-server'
                ? requiredCaps.slice(1)
                : [...requiredCaps, 'extra.scope'],
            revokedAt: scenario === 'revoked' ? pastIso : null,
            expiresAt:
              scenario === 'expired'
                ? pastIso
                : scenario === 'invalid-expiry'
                  ? 'not-a-timestamp'
                  : futureIso,
          };

          const payload =
            scenario === 'tampered-snapshot'
              ? { ok: false, grants: [serverGrant] }
              : { ok: true, grants: [serverGrant], hasMore: false, nextCursor: null };

          const authorizer = createNativeAgentGrantAuthorizer(jsonFetch(payload));
          const agent = {
            identityId: scenario === 'empty-identity' ? '   ' : grantId,
            capabilities:
              scenario === 'missing-scope-caller' ? requiredCaps.slice(1) : [...requiredCaps],
          };

          if (scenario === 'valid') {
            await expect(authorizer(agent, requiredCaps)).resolves.toBeUndefined();
          } else {
            await expect(authorizer(agent, requiredCaps)).rejects.toThrow(
              scenario === 'tampered-snapshot' ? /AGENT_GRANTS_UNAVAILABLE/ : /AGENT_CAPABILITY_DENIED/
            );
          }
        }
      ),
      { numRuns: 90 }
    );
  });
});
