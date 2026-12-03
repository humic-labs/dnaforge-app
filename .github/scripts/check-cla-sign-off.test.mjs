import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CANONICAL_REPOSITORY,
  CANONICAL_REPOSITORY_ID,
  isInternalAuthor,
  isSameRepoInternalPullRequest,
  readCommits,
  resolveUnsignedCommits,
} from './check-cla-sign-off.mjs';
import { queueContributionCommits, unresolvedQueueCommits } from './check-queue-cla.mjs';

function makeRepo(t) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'cla-provenance-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'dev');
  git('config', 'user.name', 'Fixture Committer');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(cwd, 'empty-hooks'));
  const commit = (file, { name, email, committerName = name, committerEmail = email, signed = false, message = file }) => {
    writeFileSync(path.join(cwd, file), `${file}-${Math.random()}`);
    git('add', file);
    git(
      '-c',
      `user.name=${name}`,
      '-c',
      `user.email=${email}`,
      'commit',
      ...(signed ? ['-s'] : []),
      '-m',
      message
    );
    if (committerName !== name || committerEmail !== email) {
      execFileSync(
        'git',
        ['commit', '--amend', '--no-edit'],
        {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: name,
            GIT_AUTHOR_EMAIL: email,
            GIT_COMMITTER_NAME: committerName,
            GIT_COMMITTER_EMAIL: committerEmail,
          },
        }
      );
    }
    return git('rev-parse', 'HEAD');
  };
  const base = commit('base.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: true,
    message: 'base',
  });
  return { cwd, git, base, commit };
}

function repoResponse(object) {
  return {
    data: {
      repository: {
        databaseId: CANONICAL_REPOSITORY_ID,
        nameWithOwner: CANONICAL_REPOSITORY,
        object,
      },
    },
  };
}

test('same-repo internal PR detection accepts private org members and refuses forks', () => {
  const baseEvent = {
    repository: { id: CANONICAL_REPOSITORY_ID, full_name: CANONICAL_REPOSITORY },
    pull_request: {
      author_association: 'CONTRIBUTOR',
      base: { repo: { id: CANONICAL_REPOSITORY_ID } },
      head: { repo: { id: CANONICAL_REPOSITORY_ID } },
    },
  };
  assert.equal(isSameRepoInternalPullRequest(baseEvent), true);
  assert.equal(
    isSameRepoInternalPullRequest({
      ...baseEvent,
      pull_request: { ...baseEvent.pull_request, head: { repo: { id: 999 } } },
    }),
    false
  );
  assert.equal(
    isSameRepoInternalPullRequest({
      ...baseEvent,
      pull_request: { ...baseEvent.pull_request, base: { repo: { id: 999 } } },
    }),
    false
  );
  assert.equal(isSameRepoInternalPullRequest({}), false);
});

test('internal authors are accepted on same-repo PRs but rejected when spoofed on external forks', async (t) => {
  const r = makeRepo(t);
  const internalCommit = r.commit('internal.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: false,
  });
  const externalUnsigned = r.commit('external.txt', {
    name: 'Outside Contributor',
    email: 'outside@example.invalid',
    signed: false,
  });
  const externalSigned = r.commit('external-signed.txt', {
    name: 'Outside Contributor',
    email: 'outside@example.invalid',
    signed: true,
  });
  const commits = readCommits(r.base, externalSigned, { cwd: r.cwd });
  const graphql = async ({ variables }) =>
    repoResponse({
      oid: variables.oid,
      author:
        variables.oid === internalCommit
          ? { email: '23063109+pnciaccia@users.noreply.github.com', user: { login: 'pnciaccia' } }
          : { email: 'outside@example.invalid', user: { login: 'outside-user' } },
      signature: null,
      associatedPullRequests: { nodes: [] },
    });

  const internalMissing = await resolveUnsignedCommits(commits, {
    cwd: r.cwd,
    graphql,
    sameRepoInternal: true,
  });
  assert.deepEqual(
    internalMissing.map((c) => c.sha),
    [externalUnsigned]
  );

  const forkMissing = await resolveUnsignedCommits(commits, {
    cwd: r.cwd,
    graphql,
    sameRepoInternal: false,
  });
  assert.deepEqual(
    new Set(forkMissing.map((c) => c.sha)),
    new Set([internalCommit, externalUnsigned])
  );
  assert.equal(isInternalAuthor({ email: 'outside@example.invalid', login: 'outside-user' }), false);
});

test('GitHub-signed dev squash and recursive staging promotion merge pass when trees and originals match', async (t) => {
  const r = makeRepo(t);
  r.git('switch', '-c', 'feature-318', r.base);
  const original = r.commit('feature.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: true,
  });
  r.git('switch', 'dev');
  r.git('merge', '--squash', 'feature-318');
  r.git(
    '-c',
    'user.name=Hassaan Qadir',
    '-c',
    'user.email=hassaan@dnaforge.com',
    'commit',
    '-m',
    'fix: feature (#318)\n\nSigned-off-by: Peter Ciaccia <23063109+pnciaccia@users.noreply.github.com>'
  );
  const squashed = r.git('rev-parse', 'HEAD');

  r.git('switch', '-c', 'staging', r.base);
  r.git(
    '-c',
    'user.name=Hassaan Qadir',
    '-c',
    'user.email=hassaan@dnaforge.com',
    'merge',
    '--no-ff',
    squashed,
    '-m',
    'Merge pull request #400 from humic-labs/dev'
  );
  const stagingMerge = r.git('rev-parse', 'HEAD');

  const graphql = async ({ variables }) => {
    if (variables.oid === squashed) {
      return repoResponse({
        oid: squashed,
        author: { email: 'hassaan@dnaforge.com', user: { login: 'hassaan-dnaforge' } },
        signature: {
          isValid: true,
          state: 'VALID',
          wasSignedByGitHub: true,
          signer: { login: 'web-flow' },
        },
        associatedPullRequests: {
          nodes: [
            {
              number: 318,
              state: 'MERGED',
              authorAssociation: 'MEMBER',
              baseRefName: 'dev',
              headRefName: 'feature-318',
              headRefOid: original,
              headRepository: { nameWithOwner: CANONICAL_REPOSITORY },
              mergeCommit: { oid: squashed },
            },
          ],
        },
      });
    }
    if (variables.oid === stagingMerge) {
      return repoResponse({
        oid: stagingMerge,
        author: { email: 'hassaan@dnaforge.com', user: { login: 'hassaan-dnaforge' } },
        signature: {
          isValid: true,
          state: 'VALID',
          wasSignedByGitHub: true,
          signer: { login: 'web-flow' },
        },
        associatedPullRequests: {
          nodes: [
            {
              number: 400,
              state: 'MERGED',
              authorAssociation: 'MEMBER',
              baseRefName: 'staging',
              headRefName: 'dev',
              headRefOid: squashed,
              headRepository: { nameWithOwner: CANONICAL_REPOSITORY },
              mergeCommit: { oid: stagingMerge },
            },
          ],
        },
      });
    }
    return repoResponse(null);
  };

  const missing = await resolveUnsignedCommits(readCommits(r.base, stagingMerge, { cwd: r.cwd }), {
    cwd: r.cwd,
    graphql,
    fetchHead: () => {},
    sameRepoInternal: true,
  });
  assert.deepEqual(missing, []);
});

test('generated packaging verification fails closed on tampered tree, invalid signature, or unsigned external fork commit', async (t) => {
  const r = makeRepo(t);
  r.git('switch', '-c', 'fork-pr', r.base);
  const forkUnsigned = r.commit('fork.txt', {
    name: 'Outside Contributor',
    email: 'outside@example.invalid',
    signed: false,
  });
  r.git('switch', 'dev');
  r.git('merge', '--squash', 'fork-pr');
  r.git(
    '-c',
    'user.name=Hassaan Qadir',
    '-c',
    'user.email=hassaan@dnaforge.com',
    'commit',
    '-m',
    'fork squash (#500)'
  );
  const forkSquash = r.git('rev-parse', 'HEAD');

  const forkGraphql = async ({ variables }) => {
    if (variables.oid === forkSquash) {
      return repoResponse({
        oid: forkSquash,
        author: { email: 'hassaan@dnaforge.com', user: { login: 'hassaan-dnaforge' } },
        signature: {
          isValid: true,
          state: 'VALID',
          wasSignedByGitHub: true,
          signer: { login: 'web-flow' },
        },
        associatedPullRequests: {
          nodes: [
            {
              number: 500,
              state: 'MERGED',
              authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
              baseRefName: 'dev',
              headRefName: 'fork-pr',
              headRefOid: forkUnsigned,
              headRepository: { nameWithOwner: 'outside/dnaforge-app' },
              mergeCommit: { oid: forkSquash },
            },
          ],
        },
      });
    }
    return repoResponse({
      oid: forkUnsigned,
      author: { email: 'outside@example.invalid', user: { login: 'outside-user' } },
      signature: null,
      associatedPullRequests: { nodes: [] },
    });
  };

  const forkMissing = await resolveUnsignedCommits(
    readCommits(r.base, forkSquash, { cwd: r.cwd }),
    {
      cwd: r.cwd,
      graphql: forkGraphql,
      fetchHead: () => {},
      sameRepoInternal: true,
    }
  );
  assert.deepEqual(
    forkMissing.map((c) => c.sha),
    [forkSquash]
  );

  r.git('switch', '-c', 'tampered-orig', r.base);
  const signedOrig = r.commit('good.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: true,
  });
  r.git('switch', '--detach', r.base);
  r.git('merge', '--squash', 'tampered-orig');
  writeFileSync(path.join(r.cwd, 'extra.txt'), 'injected');
  r.git('add', 'extra.txt');
  r.git(
    '-c',
    'user.name=Hassaan Qadir',
    '-c',
    'user.email=hassaan@dnaforge.com',
    'commit',
    '-m',
    'tampered squash'
  );
  const tampered = r.git('rev-parse', 'HEAD');

  const tamperedGraphql = async () =>
    repoResponse({
      oid: tampered,
      author: { email: 'hassaan@dnaforge.com', user: { login: 'hassaan-dnaforge' } },
      signature: {
        isValid: true,
        state: 'VALID',
        wasSignedByGitHub: true,
        signer: { login: 'web-flow' },
      },
      associatedPullRequests: {
        nodes: [
          {
            number: 501,
            state: 'MERGED',
            authorAssociation: 'MEMBER',
            baseRefName: 'dev',
            headRefName: 'tampered-orig',
            headRefOid: signedOrig,
            headRepository: { nameWithOwner: CANONICAL_REPOSITORY },
            mergeCommit: { oid: tampered },
          },
        ],
      },
    });

  const tamperedMissing = await resolveUnsignedCommits(
    readCommits(r.base, tampered, { cwd: r.cwd }),
    {
      cwd: r.cwd,
      graphql: tamperedGraphql,
      fetchHead: () => {},
      sameRepoInternal: true,
    }
  );
  assert.deepEqual(
    tamperedMissing.map((c) => c.sha),
    [tampered]
  );
});

test('merge queue treats same-repo internal PRs as internal while enforcing CLA on fork PRs', async (t) => {
  const r = makeRepo(t);
  r.git('switch', '-c', 'internal-branch', r.base);
  const internalHead = r.commit('internal-q.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: false,
  });
  r.git('switch', '-c', 'fork-branch', r.base);
  const spoofedForkHead = r.commit('fork-q.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: false,
  });
  r.git('switch', '--detach', r.base);
  r.git('merge', '--squash', internalHead);
  r.git('-c', 'user.name=Bot', '-c', 'user.email=bot@example.invalid', 'commit', '-m', 'q1');
  const q1 = r.git('rev-parse', 'HEAD');
  r.git('merge', '--squash', spoofedForkHead);
  r.git('-c', 'user.name=Bot', '-c', 'user.email=bot@example.invalid', 'commit', '-m', 'q2');
  const q2 = r.git('rev-parse', 'HEAD');

  const entries = [
    {
      id: 'e1',
      baseCommit: { oid: r.base },
      headCommit: { oid: q1 },
      pullRequest: {
        number: 10,
        state: 'OPEN',
        headRefOid: internalHead,
        baseRefOid: r.base,
        baseRefName: 'dev',
        authorAssociation: 'MEMBER',
        headRepository: { nameWithOwner: CANONICAL_REPOSITORY },
      },
    },
    {
      id: 'e2',
      baseCommit: { oid: q1 },
      headCommit: { oid: q2 },
      pullRequest: {
        number: 11,
        state: 'OPEN',
        headRefOid: spoofedForkHead,
        baseRefOid: r.base,
        baseRefName: 'dev',
        authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
        headRepository: { nameWithOwner: 'outside/dnaforge-app' },
      },
    },
  ];
  const commits = queueContributionCommits(r.base, q2, { cwd: r.cwd, entries });
  const missing = await unresolvedQueueCommits(commits, {
    cwd: r.cwd,
    graphql: async ({ variables }) =>
      repoResponse({
        oid: variables.oid,
        author: { email: '23063109+pnciaccia@users.noreply.github.com', user: { login: 'pnciaccia' } },
        signature: null,
        associatedPullRequests: { nodes: [] },
      }),
  });
  assert.deepEqual(
    missing.map((c) => c.sha),
    [spoofedForkHead]
  );
});

test('internal same-repo PR still rejects mixed-origin commits with unsigned external co-author or external committer', async (t) => {
  const r = makeRepo(t);
  const mixedUnsigned = r.commit('mixed-unsigned.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: false,
    message: 'feat: mixed\n\nCo-authored-by: Outside Person <outside@example.invalid>',
  });
  const mixedSigned = r.commit('mixed-signed.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: false,
    message:
      'feat: mixed signed\n\nCo-authored-by: Outside Person <outside@example.invalid>\nSigned-off-by: Outside Person <outside@example.invalid>',
  });
  const externalCommitter = r.commit('external-committer.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    committerName: 'Outside Committer',
    committerEmail: 'outside@example.invalid',
    signed: false,
    message: 'feat: external committer',
  });
  const internalCoAuthor = r.commit('internal-coauthor.txt', {
    name: 'Peter Ciaccia',
    email: '23063109+pnciaccia@users.noreply.github.com',
    signed: false,
    message: 'feat: internal pair\n\nCo-authored-by: Hassaan Qadir <hassaan@dnaforge.com>',
  });

  const commits = readCommits(r.base, internalCoAuthor, { cwd: r.cwd });
  const missing = await resolveUnsignedCommits(commits, {
    cwd: r.cwd,
    sameRepoInternal: true,
    graphql: async ({ variables }) =>
      repoResponse({
        oid: variables.oid,
        author: { email: '23063109+pnciaccia@users.noreply.github.com', user: { login: 'pnciaccia' } },
        committer:
          variables.oid === externalCommitter
            ? { email: 'outside@example.invalid', user: { login: 'outside-user' } }
            : { email: '23063109+pnciaccia@users.noreply.github.com', user: { login: 'pnciaccia' } },
        signature: null,
        associatedPullRequests: { nodes: [] },
      }),
  });
  assert.deepEqual(
    new Set(missing.map((c) => c.sha)),
    new Set([mixedUnsigned, externalCommitter])
  );
  assert.equal(missing.some((c) => c.sha === mixedSigned || c.sha === internalCoAuthor), false);
});
