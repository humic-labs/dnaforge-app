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
  const commit = (
    file,
    { name, email, committerName = name, committerEmail = email, signed = false, message = file }
  ) => {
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
      execFileSync('git', ['commit', '--amend', '--no-edit'], {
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
      });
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

function makeRestApi(commitsMap, pullsMap = {}) {
  return async (route) => {
    const pullsMatch = /^repos\/humic-labs\/dnaforge-app\/commits\/([a-f0-9]{40})\/pulls/u.exec(
      route
    );
    if (pullsMatch) return pullsMap[pullsMatch[1]] ?? [];
    const commitMatch = /^repos\/humic-labs\/dnaforge-app\/commits\/([a-f0-9]{40})$/u.exec(route);
    if (commitMatch && commitsMap[commitMatch[1]]) return commitsMap[commitMatch[1]];
    throw new Error(`Unexpected route ${route}`);
  };
}

const canonicalRepo = { id: CANONICAL_REPOSITORY_ID, full_name: CANONICAL_REPOSITORY };

test('same-repo internal PR detection accepts private org members and refuses forks', () => {
  const baseEvent = {
    repository: canonicalRepo,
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
  const api = makeRestApi({
    [internalCommit]: {
      sha: internalCommit,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 23063109, login: 'pnciaccia' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
    [externalUnsigned]: {
      sha: externalUnsigned,
      author: { id: 999999, login: 'outside-user' },
      committer: { id: 999999, login: 'outside-user' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
  });

  const internalMissing = await resolveUnsignedCommits(commits, {
    cwd: r.cwd,
    api,
    sameRepoInternal: true,
  });
  assert.deepEqual(
    internalMissing.map((c) => c.sha),
    [externalUnsigned]
  );

  const forkMissing = await resolveUnsignedCommits(commits, {
    cwd: r.cwd,
    api,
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
    'fix: feature (#318)'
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

  const api = makeRestApi(
    {
      [squashed]: {
        sha: squashed,
        author: { id: 292275845, login: 'hassaan-dnaforge' },
        committer: { id: 19864447, login: 'web-flow' },
        commit: { verification: { verified: true, reason: 'valid' } },
      },
      [stagingMerge]: {
        sha: stagingMerge,
        author: { id: 292275845, login: 'hassaan-dnaforge' },
        committer: { id: 19864447, login: 'web-flow' },
        commit: { verification: { verified: true, reason: 'valid' } },
      },
    },
    {
      [squashed]: [
        {
          number: 318,
          state: 'closed',
          merged_at: '2026-12-03T21:00:00Z',
          merge_commit_sha: squashed,
          base: { ref: 'dev', repo: canonicalRepo },
          head: { sha: original, repo: canonicalRepo },
        },
      ],
      [stagingMerge]: [
        {
          number: 400,
          state: 'closed',
          merged_at: '2026-12-03T22:00:00Z',
          merge_commit_sha: stagingMerge,
          base: { ref: 'staging', repo: canonicalRepo },
          head: { sha: squashed, repo: canonicalRepo },
        },
      ],
    }
  );

  const missing = await resolveUnsignedCommits(readCommits(r.base, stagingMerge, { cwd: r.cwd }), {
    cwd: r.cwd,
    api,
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

  const forkApi = makeRestApi(
    {
      [forkSquash]: {
        sha: forkSquash,
        author: { id: 292275845, login: 'hassaan-dnaforge' },
        committer: { id: 19864447, login: 'web-flow' },
        commit: { verification: { verified: true, reason: 'valid' } },
      },
      [forkUnsigned]: {
        sha: forkUnsigned,
        author: { id: 999999, login: 'outside-user' },
        committer: { id: 999999, login: 'outside-user' },
        commit: { verification: { verified: false, reason: 'unsigned' } },
      },
    },
    {
      [forkSquash]: [
        {
          number: 500,
          state: 'closed',
          merged_at: '2026-12-03T21:00:00Z',
          merge_commit_sha: forkSquash,
          base: { ref: 'dev', repo: canonicalRepo },
          head: { sha: forkUnsigned, repo: { id: 9999, full_name: 'outside/dnaforge-app' } },
        },
      ],
    }
  );

  const forkMissing = await resolveUnsignedCommits(
    readCommits(r.base, forkSquash, { cwd: r.cwd }),
    {
      cwd: r.cwd,
      api: forkApi,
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

  const tamperedApi = makeRestApi(
    {
      [tampered]: {
        sha: tampered,
        author: { id: 292275845, login: 'hassaan-dnaforge' },
        committer: { id: 19864447, login: 'web-flow' },
        commit: { verification: { verified: true, reason: 'valid' } },
      },
    },
    {
      [tampered]: [
        {
          number: 501,
          state: 'closed',
          merged_at: '2026-12-03T21:00:00Z',
          merge_commit_sha: tampered,
          base: { ref: 'dev', repo: canonicalRepo },
          head: { sha: signedOrig, repo: canonicalRepo },
        },
      ],
    }
  );

  const tamperedMissing = await resolveUnsignedCommits(
    readCommits(r.base, tampered, { cwd: r.cwd }),
    {
      cwd: r.cwd,
      api: tamperedApi,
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
        headRepository: { databaseId: CANONICAL_REPOSITORY_ID, nameWithOwner: CANONICAL_REPOSITORY },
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
        headRepository: { databaseId: 9999, nameWithOwner: 'outside/dnaforge-app' },
      },
    },
  ];
  const commits = queueContributionCommits(r.base, q2, { cwd: r.cwd, entries });
  const api = makeRestApi({
    [internalHead]: {
      sha: internalHead,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 23063109, login: 'pnciaccia' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
    [spoofedForkHead]: {
      sha: spoofedForkHead,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 23063109, login: 'pnciaccia' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
  });
  const missing = await unresolvedQueueCommits(commits, { cwd: r.cwd, api });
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
  const api = makeRestApi({
    [mixedUnsigned]: {
      sha: mixedUnsigned,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 23063109, login: 'pnciaccia' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
    [mixedSigned]: {
      sha: mixedSigned,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 23063109, login: 'pnciaccia' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
    [externalCommitter]: {
      sha: externalCommitter,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 999999, login: 'outside-user' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
    [internalCoAuthor]: {
      sha: internalCoAuthor,
      author: { id: 23063109, login: 'pnciaccia' },
      committer: { id: 23063109, login: 'pnciaccia' },
      commit: { verification: { verified: false, reason: 'unsigned' } },
    },
  });
  const missing = await resolveUnsignedCommits(commits, {
    cwd: r.cwd,
    sameRepoInternal: true,
    api,
  });
  assert.deepEqual(
    new Set(missing.map((c) => c.sha)),
    new Set([mixedUnsigned, externalCommitter])
  );
  assert.equal(missing.some((c) => c.sha === mixedSigned || c.sha === internalCoAuthor), false);
});
