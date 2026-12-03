import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[a-f0-9]{40}$/u;
const BOT = /\[bot\]@users\.noreply\.github\.com$/iu;
export const CANONICAL_REPOSITORY = 'humic-labs/dnaforge-app';
export const CANONICAL_REPOSITORY_ID = 1454956566;
export const INTERNAL_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const INTERNAL_LOGINS = new Set(['pnciaccia', 'hassaan-dnaforge']);
const INTERNAL_EMAILS = new Set([
  '23063109+pnciaccia@users.noreply.github.com',
  '292275845+hassaan-dnaforge@users.noreply.github.com',
]);
const INTERNAL_DOMAINS = ['@dnaforge.com', '@humiclabs.com'];
const GITHUB_COMMITTER_EMAILS = new Set(['noreply@github.com']);
const PROTECTED_BRANCHES = new Set(['main', 'dev', 'staging', 'prod']);

function trailerAddress(line) {
  return /<([^>]+)>\s*$/u.exec(line)?.[1]?.trim().toLowerCase();
}

export function isInternalAuthor({ email, login } = {}) {
  if (typeof login === 'string' && INTERNAL_LOGINS.has(login.toLowerCase())) return true;
  if (typeof email !== 'string') return false;
  const normalized = email.trim().toLowerCase();
  return (
    INTERNAL_EMAILS.has(normalized) ||
    INTERNAL_DOMAINS.some((domain) => normalized.endsWith(domain))
  );
}

export function isInternalCommit(commit, info) {
  if (!isInternalAuthor({ email: commit.email, login: info?.author?.user?.login })) return false;
  const committerEmail = commit.committerEmail?.trim().toLowerCase();
  if (
    committerEmail &&
    !BOT.test(committerEmail) &&
    !GITHUB_COMMITTER_EMAILS.has(committerEmail) &&
    !isInternalAuthor({ email: committerEmail, login: info?.committer?.user?.login })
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

export async function githubGraphql(body, { token = process.env.GH_TOKEN, fetchImpl = fetch } = {}) {
  if (!token) throw new Error('GitHub provenance lookup requires GH_TOKEN');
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

const COMMIT_PROVENANCE_QUERY = `query($owner:String!,$name:String!,$oid:GitObjectID!){
  repository(owner:$owner,name:$name){
    databaseId nameWithOwner
    object(oid:$oid){
      ... on Commit{
        oid
        author{email user{login}}
        committer{email user{login}}
        signature{isValid state wasSignedByGitHub signer{login}}
        associatedPullRequests(first:20){
          nodes{
            number state baseRefName headRefName headRefOid
            headRepository{databaseId nameWithOwner}
            mergeCommit{oid}
          }
        }
      }
    }
  }
}`;

export async function queryCommitProvenance(sha, { graphql, cache } = {}) {
  if (!SHA.test(sha) || !graphql) return null;
  if (cache?.has(sha)) return cache.get(sha);
  const [owner, name] = CANONICAL_REPOSITORY.split('/');
  const result = await graphql({
    query: COMMIT_PROVENANCE_QUERY,
    variables: { owner, name, oid: sha },
  });
  const repository = result?.data?.repository;
  if (
    repository?.databaseId !== CANONICAL_REPOSITORY_ID ||
    repository?.nameWithOwner !== CANONICAL_REPOSITORY
  ) {
    throw new Error('GitHub provenance repository identity differs');
  }
  const commit = repository.object ?? null;
  cache?.set(sha, commit);
  return commit;
}

export function fetchPullRequestHead(pr, { cwd, env = process.env } = {}) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    if (git('cat-file', '-t', pr.headRefOid) === 'commit') return;
  } catch {}
  git('fetch', '--no-tags', 'origin', `refs/pull/${pr.number}/head`);
  const fetched = git('rev-parse', 'FETCH_HEAD');
  if (fetched !== pr.headRefOid) {
    throw new Error(`Pull request #${pr.number} head changed while fetching`);
  }
}

async function verifyGeneratedPackaging(
  sha,
  info,
  { cwd, env, graphql, fetchHead, provenanceCache, resolvedCache, visited }
) {
  if (visited.has(sha)) return false;
  const sig = info?.signature;
  if (
    sig?.isValid !== true ||
    sig.state !== 'VALID' ||
    sig.wasSignedByGitHub !== true ||
    sig.signer?.login !== 'web-flow'
  ) {
    return false;
  }
  const matchingPrs = (info.associatedPullRequests?.nodes ?? []).filter(
    (pr) =>
      pr?.state === 'MERGED' &&
      pr.mergeCommit?.oid === sha &&
      PROTECTED_BRANCHES.has(pr.baseRefName) &&
      Number.isSafeInteger(pr.number) &&
      pr.number > 0 &&
      SHA.test(pr.headRefOid ?? '')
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
    (parents.length === 2 && parents[1] !== pr.headRefOid)
  ) {
    return false;
  }
  fetchHead(pr, { cwd, env });
  const mergedTree = git('merge-tree', '--write-tree', parents[0], pr.headRefOid);
  if (mergedTree !== tree) return false;
  const originals = readCommits(parents[0], pr.headRefOid, { cwd, env });
  if (originals.length === 0) return false;
  const prIsInternal =
    pr.headRepository?.nameWithOwner === CANONICAL_REPOSITORY &&
    (pr.headRepository.databaseId === undefined ||
      pr.headRepository.databaseId === CANONICAL_REPOSITORY_ID);
  const nextVisited = new Set(visited).add(sha);
  const remaining = await resolveUnsignedCommits(originals, {
    cwd,
    env,
    graphql,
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
    graphql,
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
      const info = graphql
        ? await queryCommitProvenance(commit.sha, { graphql, cache: provenanceCache })
        : null;
      if (info?.signature?.wasSignedByGitHub === true) {
        resolved = await verifyGeneratedPackaging(commit.sha, info, {
          cwd,
          env,
          graphql,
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
  const graphql = process.env.GH_TOKEN ? (body) => githubGraphql(body) : null;
  const sameRepoInternal = isSameRepoInternalPullRequest(event);
  const missing = await resolveUnsignedCommits(readCommits(base, head), {
    graphql,
    sameRepoInternal,
  });
  if (missing.length > 0) {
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
