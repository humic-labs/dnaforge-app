import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[a-f0-9]{40}$/u;
const BOT = /\[bot\]@users\.noreply\.github\.com$/iu;
export const CANONICAL_REPOSITORY = 'humic-labs/dnaforge-app';
export const CANONICAL_REPOSITORY_ID = 1454956566;
export const INTERNAL_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const INTERNAL_USER_IDS = new Set([23063109, 292275845]);
const INTERNAL_LOGINS = new Set(['pnciaccia', 'hassaan-dnaforge']);
const INTERNAL_EMAILS = new Set([
  '23063109+pnciaccia@users.noreply.github.com',
  '292275845+hassaan-dnaforge@users.noreply.github.com',
]);
const INTERNAL_DOMAINS = ['@dnaforge.com', '@humiclabs.com'];
const GITHUB_WEB_FLOW_ID = 19864447;
const GITHUB_COMMITTER_EMAILS = new Set(['noreply@github.com']);
const PROTECTED_BRANCHES = new Set(['main', 'dev', 'staging', 'prod']);

function trailerAddress(line) {
  return /<([^>]+)>\s*$/u.exec(line)?.[1]?.trim().toLowerCase();
}

export function isInternalAuthor({ email, login, id } = {}) {
  if (Number.isSafeInteger(id) && INTERNAL_USER_IDS.has(id)) return true;
  if (typeof login === 'string' && INTERNAL_LOGINS.has(login.toLowerCase())) return true;
  if (typeof email !== 'string') return false;
  const normalized = email.trim().toLowerCase();
  return (
    INTERNAL_EMAILS.has(normalized) ||
    INTERNAL_DOMAINS.some((domain) => normalized.endsWith(domain))
  );
}

export function isInternalCommit(commit, info) {
  if (
    !isInternalAuthor({
      email: commit.email,
      login: info?.author?.login,
      id: info?.author?.id,
    })
  ) {
    return false;
  }
  const committerEmail = commit.committerEmail?.trim().toLowerCase();
  if (
    committerEmail &&
    !BOT.test(committerEmail) &&
    !GITHUB_COMMITTER_EMAILS.has(committerEmail) &&
    !isInternalAuthor({
      email: committerEmail,
      login: info?.committer?.login,
      id: info?.committer?.id,
    })
  ) {
    return false;
  }
  const signedAddresses = new Set((commit.signOffs ?? []).map(trailerAddress).filter(Boolean));
  for (const coAuthor of commit.coAuthors ?? []) {
    const address = trailerAddress(coAuthor);
    if (!address || BOT.test(address) || isInternalAuthor({ email: address })) continue;
    if (!signedAddresses.has(address)) return false;
  }
  return true;
}

export function isSameRepoInternalPullRequest(event) {
  return (
    event?.repository?.id === CANONICAL_REPOSITORY_ID &&
    event?.repository?.full_name === CANONICAL_REPOSITORY &&
    event?.pull_request?.base?.repo?.id === CANONICAL_REPOSITORY_ID &&
    event?.pull_request?.head?.repo?.id === CANONICAL_REPOSITORY_ID
  );
}

export function isSameRepoInternalEntry(entry) {
  const headRepo = entry?.pullRequest?.headRepository;
  return (
    headRepo?.nameWithOwner === CANONICAL_REPOSITORY &&
    (headRepo.databaseId === undefined || headRepo.databaseId === CANONICAL_REPOSITORY_ID)
  );
}

export function unsignedCommits(commits) {
  return commits.filter(({ email, signOffs }) => {
    if (BOT.test(email)) return false;
    return !signOffs.some((line) => {
      const address = /<([^>]+)>\s*$/u.exec(line)?.[1];
      return address !== undefined && address.toLowerCase() === email.toLowerCase();
    });
  });
}

export function readCommits(base, head, { cwd, env = process.env } = {}) {
  const git = (args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  return git(['rev-list', `${base}..${head}`])
    .split('\n')
    .filter(Boolean)
    .map((sha) => ({
      sha,
      email: git(['log', '-1', '--format=%ae', sha]).trim(),
      committerEmail: git(['log', '-1', '--format=%ce', sha]).trim(),
      signOffs: git([
        'log',
        '-1',
        '--format=%(trailers:key=Signed-off-by,valueonly,unfold,separator=%x00)',
        sha,
      ])
        .split('\0')
        .map((line) => line.trim())
        .filter(Boolean),
      coAuthors: git([
        'log',
        '-1',
        '--format=%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x00)',
        sha,
      ])
        .split('\0')
        .map((line) => line.trim())
        .filter(Boolean),
    }));
}

export async function githubRest(route, { token = process.env.GH_TOKEN, fetchImpl = fetch } = {}) {
  if (!token) throw new Error('GitHub provenance lookup requires GH_TOKEN');
  const response = await fetchImpl(`https://api.github.com/${route.replace(/^\/+/u, '')}`, {
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'dnaforge-cla-check',
      'x-github-api-version': '2022-11-28',
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub REST ${route} returned ${response.status}`);
  return response.json();
}

export async function githubGraphql(body, { token = process.env.GH_TOKEN, fetchImpl = fetch } = {}) {
  if (!token) throw new Error('GitHub GraphQL lookup requires GH_TOKEN');
  const response = await fetchImpl('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'dnaforge-cla-check',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL returned ${response.status}`);
  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(`GitHub GraphQL failed: ${payload.errors.map((e) => e.message).join('; ')}`);
  }
  return payload;
}

export async function queryCommitProvenance(sha, { api, cache } = {}) {
  if (!SHA.test(sha) || !api) return null;
  if (cache?.has(sha)) return cache.get(sha);
  const commit = await api(`repos/${CANONICAL_REPOSITORY}/commits/${sha}`);
  if (commit?.sha !== sha) throw new Error('GitHub commit identity differs');
  const isWebFlow =
    commit.committer?.id === GITHUB_WEB_FLOW_ID &&
    commit.committer?.login === 'web-flow' &&
    commit.commit?.verification?.verified === true &&
    commit.commit?.verification?.reason === 'valid';
  const pulls = isWebFlow
    ? await api(`repos/${CANONICAL_REPOSITORY}/commits/${sha}/pulls?per_page=100`)
    : [];
  const info = {
    sha: commit.sha,
    author: commit.author ? { id: commit.author.id, login: commit.author.login } : null,
    committer: commit.committer ? { id: commit.committer.id, login: commit.committer.login } : null,
    isWebFlow,
    pulls: Array.isArray(pulls) ? pulls : [],
  };
  cache?.set(sha, info);
  return info;
}

export function fetchPullRequestHead(pr, { cwd, env = process.env } = {}) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const expected = pr.head?.sha ?? pr.headRefOid;
  try {
    if (git('cat-file', '-t', expected) === 'commit') return;
  } catch {}
  git('fetch', '--no-tags', 'origin', `refs/pull/${pr.number}/head`);
  const fetched = git('rev-parse', 'FETCH_HEAD');
  if (fetched !== expected) {
    throw new Error(`Pull request #${pr.number} head changed while fetching`);
  }
}

async function verifyGeneratedPackaging(
  sha,
  info,
  { cwd, env, api, fetchHead, provenanceCache, resolvedCache, visited }
) {
  if (visited.has(sha) || !info?.isWebFlow) return false;
  const matchingPrs = (info.pulls ?? []).filter(
    (pr) =>
      pr?.state === 'closed' &&
      Boolean(pr.merged_at) &&
      pr.merge_commit_sha === sha &&
      pr.base?.repo?.id === CANONICAL_REPOSITORY_ID &&
      pr.base?.repo?.full_name === CANONICAL_REPOSITORY &&
      PROTECTED_BRANCHES.has(pr.base?.ref) &&
      Number.isSafeInteger(pr.number) &&
      pr.number > 0 &&
      SHA.test(pr.head?.sha ?? '')
  );
  if (matchingPrs.length !== 1) return false;
  const pr = matchingPrs[0];
  const git = (...args) =>
    execFileSync('git', ['--no-replace-objects', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const [parentLine, tree] = git('show', '-s', '--format=%P%n%T', sha).split('\n');
  const parents = (parentLine ?? '').split(' ').filter(Boolean);
  if (
    !SHA.test(tree ?? '') ||
    (parents.length !== 1 && parents.length !== 2) ||
    !parents.every((parent) => SHA.test(parent)) ||
    (parents.length === 2 && parents[1] !== pr.head.sha)
  ) {
    return false;
  }
  fetchHead(pr, { cwd, env });
  const mergedTree = git('merge-tree', '--write-tree', parents[0], pr.head.sha);
  if (mergedTree !== tree) return false;
  const originals = readCommits(parents[0], pr.head.sha, { cwd, env });
  if (originals.length === 0) return false;
  const prIsInternal =
    pr.head?.repo?.id === CANONICAL_REPOSITORY_ID &&
    pr.head?.repo?.full_name === CANONICAL_REPOSITORY;
  const nextVisited = new Set(visited).add(sha);
  const remaining = await resolveUnsignedCommits(originals, {
    cwd,
    env,
    api,
    fetchHead,
    sameRepoInternal: prIsInternal,
    provenanceCache,
    resolvedCache,
    visited: nextVisited,
  });
  return remaining.length === 0;
}

export async function resolveUnsignedCommits(
  commits,
  {
    cwd,
    env = process.env,
    api,
    fetchHead = fetchPullRequestHead,
    sameRepoInternal = false,
    provenanceCache = new Map(),
    resolvedCache = new Map(),
    visited = new Set(),
  } = {}
) {
  const missing = unsignedCommits(commits);
  if (missing.length === 0) return [];
  const unresolved = [];
  for (const commit of missing) {
    const cacheKey = `${sameRepoInternal ? 'internal' : 'external'}:${commit.sha}`;
    if (resolvedCache.has(cacheKey)) {
      if (!resolvedCache.get(cacheKey)) unresolved.push(commit);
      continue;
    }
    let resolved = false;
    try {
      const info = api
        ? await queryCommitProvenance(commit.sha, { api, cache: provenanceCache })
        : null;
      if (info?.isWebFlow) {
        resolved = await verifyGeneratedPackaging(commit.sha, info, {
          cwd,
          env,
          api,
          fetchHead,
          provenanceCache,
          resolvedCache,
          visited,
        });
      } else if (sameRepoInternal && isInternalCommit(commit, info)) {
        resolved = true;
      }
    } catch (error) {
      console.error(`Provenance check failed for ${commit.sha.slice(0, 12)}: ${error.message}`);
      resolved = false;
    }
    resolvedCache.set(cacheKey, resolved);
    if (!resolved) unresolved.push(commit);
  }
  return unresolved;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [base, head] = process.argv.slice(2);
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : {};
  const api = process.env.GH_TOKEN ? (route) => githubRest(route) : null;
  const sameRepoInternal = isSameRepoInternalPullRequest(event);
  const missing = await resolveUnsignedCommits(readCommits(base, head), {
    api,
    sameRepoInternal,
  });
  if (missing.length > 0) {
    console.error(
      `CLA check context: sameRepoInternal=${sameRepoInternal} repoId=${event?.repository?.id ?? 'none'} headRepoId=${event?.pull_request?.head?.repo?.id ?? 'none'}`
    );
    console.error(
      'These commits need a Signed-off-by line with their author email (git commit -s):'
    );
    for (const { sha, email } of missing) console.error(`  ${sha.slice(0, 12)}  ${email}`);
    console.error('The line means you agree to the Contributor License Agreement in CLA.md.');
    process.exitCode = 1;
  } else {
    console.log('Every commit agrees to the Contributor License Agreement.');
  }
}
