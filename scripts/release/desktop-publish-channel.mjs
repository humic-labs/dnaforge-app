#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

export const CHANNELS = ['stable', 'beta'];
export const FEED_ROOT = 'humic/updates';
export const LEGACY_FEED_ROOT = 'updates';
export const DEFAULT_UPDATE_MIRROR_REPO = 'humic-labs/dnaforge-update-mirror';
const CUSTOMER_VERSION = /^\d+\.\d+\.\d+$/;
const DRY_RUN_VERSION = /^\d+\.\d+\.\d+-rc\.\d+$/;
const DRY_RUN_PREFIX = /^dryrun\/(\d+\.\d+\.\d+-rc\.\d+)\/run-\d+-\d+\/$/;

export function mirrorConfig(env = process.env) {
  const repo = env.UPDATE_MIRROR_REPO || DEFAULT_UPDATE_MIRROR_REPO;
  const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(repo);
  assert.ok(match, 'UPDATE_MIRROR_REPO must be owner/name');
  const pagesUrl = (
    env.UPDATE_MIRROR_PAGES_URL || `https://${match[1].toLowerCase()}.github.io/${match[2]}`
  ).replace(/\/$/, '');
  assert.match(pagesUrl, /^https:\/\//, 'UPDATE_MIRROR_PAGES_URL must be an https URL');
  return { repo, pagesUrl };
}

export function publicationTarget(env = process.env) {
  const mode = env.DESKTOP_PUBLICATION_MODE;
  assert.ok(
    mode === 'customer' || mode === 'dry-run',
    'DESKTOP_PUBLICATION_MODE must be customer or dry-run'
  );
  for (const name of ['R2_ACCOUNT_ID', 'R2_BUCKET_NAME', 'R2_PUBLIC_URL', 'CANDIDATE_R2_BUCKET_NAME'])
    assert.ok(env[name], `${name} is required`);
  const prefix = env.DESKTOP_PUBLICATION_PREFIX ?? '';
  if (mode === 'dry-run') {
    assert.equal(
      env.R2_BUCKET_NAME,
      env.CANDIDATE_R2_BUCKET_NAME,
      'A dry run may write only to the candidates bucket'
    );
    assert.match(prefix, DRY_RUN_PREFIX, 'A dry run requires its dryrun/<version>/run-<id>-<attempt>/ prefix');
  } else {
    assert.notEqual(
      env.R2_BUCKET_NAME,
      env.CANDIDATE_R2_BUCKET_NAME,
      'Customer publication must not target the candidates bucket'
    );
    assert.equal(prefix, '', 'Customer publication writes the bucket root');
  }
  return {
    mode,
    dryRun: mode === 'dry-run',
    prefix,
    accountId: env.R2_ACCOUNT_ID,
    bucket: env.R2_BUCKET_NAME,
    publicUrl: env.R2_PUBLIC_URL.replace(/\/$/, ''),
  };
}

export function assertPublishableVersion(target, version) {
  if (target.dryRun) {
    assert.match(version, DRY_RUN_VERSION, 'A dry run publishes only X.Y.Z-rc.N');
    assert.equal(DRY_RUN_PREFIX.exec(target.prefix)?.[1], version, 'The dry-run prefix names another version');
  } else {
    assert.match(version, CUSTOMER_VERSION, 'Customer publication takes only X.Y.Z');
  }
}

export function payloadNames(version) {
  return {
    'macos-arm64': [
      `DNAForge-${version}-arm64.dmg`,
      `DNAForge-${version}-arm64-mac.zip`,
      `DNAForge-${version}-arm64-mac.zip.blockmap`,
    ],
    'macos-x64': [
      `DNAForge-${version}.dmg`,
      `DNAForge-${version}-mac.zip`,
      `DNAForge-${version}-mac.zip.blockmap`,
    ],
    windows: [`DNAForge-Setup-${version}.exe`, `DNAForge-Setup-${version}.exe.blockmap`],
  };
}

export const SUMS_FILES = ['SHA256SUMS-macos-arm64', 'SHA256SUMS-macos-x64', 'SHA256SUMS-windows-x64'];

export function downloadName(name, version) {
  return name === `DNAForge-${version}.dmg` ? `DNAForge-${version}-x64.dmg` : name;
}

export function feedFiles(channel) {
  return {
    [`${FEED_ROOT}/${channel}/arm64/latest-mac.yml`]: 'latest-mac-arm64.yml',
    [`${FEED_ROOT}/${channel}/x64/latest-mac.yml`]: 'latest-mac-x64.yml',
    [`${FEED_ROOT}/${channel}/arm64/latest.yml`]: 'latest.yml',
    [`${FEED_ROOT}/${channel}/x64/latest.yml`]: 'latest.yml',
    [`${LEGACY_FEED_ROOT}/${channel}/arm64/latest.yml`]: 'latest.yml',
    [`${LEGACY_FEED_ROOT}/${channel}/x64/latest.yml`]: 'latest.yml',
  };
}

export function rewriteManifest(text, payloadBaseUrl, version) {
  const manifest = parse(text);
  if (manifest?.version !== version)
    throw new Error(`manifest version ${manifest?.version} is not ${version}`);
  if (!Array.isArray(manifest.files) || manifest.files.length === 0)
    throw new Error('manifest has no files');
  const absolute = (name) => `${payloadBaseUrl}/${encodeURIComponent(name)}`;
  manifest.files = manifest.files.map((file) => ({ ...file, url: absolute(file.url) }));
  if (manifest.path) manifest.path = absolute(manifest.path);
  return stringify(manifest);
}

export function latestJson(version, payloads, publishedAt) {
  const files = Object.fromEntries(
    payloads
      .filter((p) => /\.(dmg|exe)$/.test(p.name))
      .map((p) => [
        downloadName(p.name, version),
        { key: `desktop/${version}/${p.name}`, sha256: p.sha256, size: p.size },
      ])
  );
  return `${JSON.stringify({ version, publishedAt, files }, null, 2)}\n`;
}

export function compareVersions(a, b) {
  const split = (v) => {
    const [core, pre = ''] = v.split('-');
    return [...core.split('.').map(Number), pre];
  };
  const [x, y] = [split(a), split(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  if (x[3] === y[3]) return 0;
  if (!x[3]) return 1;
  if (!y[3]) return -1;
  const [nx, ny] = [x[3].replace(/^rc\./, ''), y[3].replace(/^rc\./, '')];
  if (/^\d+$/.test(nx) && /^\d+$/.test(ny)) return Number(nx) - Number(ny);
  return x[3] < y[3] ? -1 : 1;
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (c) => hash.update(c))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

export function readSums(dir, files = SUMS_FILES) {
  const sums = new Map();
  for (const file of files) {
    for (const line of readFileSync(join(dir, file), 'utf8').trim().split('\n')) {
      const [sha, name] = line.trim().split(/\s+\*?/);
      assert.match(sha ?? '', /^[0-9a-f]{64}$/, `${file} has a malformed line`);
      assert.ok(name && !name.includes('/'), `${file} names an unsafe path`);
      sums.set(name, sha);
    }
  }
  return sums;
}

export async function verifiedPayloads(dir, version) {
  const sums = readSums(dir);
  const payloads = Object.values(payloadNames(version))
    .flat()
    .map((name) => ({ name, path: join(dir, name), sha256: sums.get(name) }));
  for (const p of payloads) {
    if (!p.sha256 || (await sha256File(p.path)) !== p.sha256)
      throw new Error(`${p.name} does not match its SHA256SUMS entry`);
    p.size = statSync(p.path).size;
  }
  return payloads;
}

async function sha256Url(url, attempts = 5) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: 'follow', cache: 'no-store' });
      if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
      const hash = createHash('sha256');
      for await (const chunk of response.body) hash.update(chunk);
      return hash.digest('hex');
    } catch (error) {
      if (attempt >= attempts) throw error;
      await new Promise((r) => setTimeout(r, 10_000 * attempt));
    }
  }
}

export async function fetchPublicText(url) {
  const response = await fetch(url, { cache: 'no-store', redirect: 'follow' });
  if (response.status === 404) return null;
  assert.ok(response.ok, `Public read failed: ${response.status} ${url}`);
  return response.text();
}

const freshSuffix = (fresh) => (fresh ? `?native_update=${Date.now()}-${Math.random().toString(16).slice(2)}` : '');

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(
      `${cmd} ${args.slice(0, 3).join(' ')} failed: ${result.stderr || result.stdout}`
    );
  }
  return result;
}

export class R2 {
  constructor(target = publicationTarget()) {
    this.target = target;
    this.dryRun = target.dryRun;
    this.prefix = target.prefix;
    this.bucket = target.bucket;
    this.endpoint = `https://${target.accountId}.r2.cloudflarestorage.com`;
    this.publicUrl = target.publicUrl;
  }
  key(key) {
    assert.ok(key && !key.startsWith('/') && !key.includes('..'), `unsafe R2 key ${key}`);
    return `${this.prefix}${key}`;
  }
  s3(args, allowFailure = false) {
    return run(
      'aws',
      ['s3api', ...args, '--bucket', this.bucket, '--endpoint-url', this.endpoint],
      { allowFailure }
    );
  }
  head(key) {
    const r = this.s3(['head-object', '--key', this.key(key)], true);
    if (r.status === 0) return JSON.parse(r.stdout);
    if (/\((404|NoSuchKey|NotFound)\)/.test(r.stderr ?? '')) return null;
    throw new Error(`R2 object metadata could not be read: ${key}`);
  }
  getFile(key) {
    const metadata = this.head(key);
    if (!metadata) return null;
    const path = join(mkdtempSync(join(tmpdir(), 'r2-')), 'object');
    this.s3(['get-object', '--key', this.key(key), '--if-match', metadata.ETag, path]);
    return { path, etag: metadata.ETag };
  }
  get(key) {
    const file = this.getFile(key);
    return file && { text: readFileSync(file.path, 'utf8'), etag: file.etag };
  }
  putOnce(key, path, sha256) {
    const current = this.head(key);
    if (current) {
      if (current.Metadata?.sha256 !== sha256)
        throw new Error(`R2 ${key} exists with different bytes`);
      return;
    }
    this.s3([
      'put-object',
      '--key',
      this.key(key),
      '--body',
      path,
      '--if-none-match',
      '*',
      '--metadata',
      `sha256=${sha256}`,
    ]);
  }
  putText(key, text, etag) {
    const path = join(mkdtempSync(join(tmpdir(), 'r2-')), 'object');
    writeFileSync(path, text);
    const guard = etag ? ['--if-match', etag] : ['--if-none-match', '*'];
    const type = key.endsWith('.json') ? 'application/json' : 'application/yaml';
    this.s3([
      'put-object',
      '--key',
      this.key(key),
      '--body',
      path,
      ...guard,
      '--content-type',
      type,
      '--cache-control',
      'no-cache, no-store, must-revalidate',
    ]);
  }
  remove(key) {
    this.s3(['delete-object', '--key', this.key(key)]);
  }
  async readPublic(key, { fresh = false } = {}) {
    if (this.dryRun) return this.get(key)?.text ?? null;
    return fetchPublicText(`${this.publicUrl}/${key}${freshSuffix(fresh)}`);
  }
  async sha256Public(key) {
    if (!this.dryRun)
      return sha256Url(`${this.publicUrl}/${key.split('/').map(encodeURIComponent).join('/')}`);
    const file = this.getFile(key);
    assert.ok(file, `dry-run object is missing: ${key}`);
    return sha256File(file.path);
  }
}

export class PublicR2 {
  constructor(publicUrl) {
    assert.match(publicUrl ?? '', /^https:\/\//, 'The public R2 URL is missing');
    this.publicUrl = publicUrl.replace(/\/$/, '');
  }
  readPublic(key, { fresh = false } = {}) {
    return fetchPublicText(`${this.publicUrl}/${key}${freshSuffix(fresh)}`);
  }
}

export class Mirror {
  constructor(version, channel, { prerelease = false, config = mirrorConfig() } = {}) {
    if (!process.env.MIRROR_TOKEN) throw new Error('MIRROR_TOKEN is required');
    this.config = config;
    this.env = { ...process.env, GH_TOKEN: process.env.MIRROR_TOKEN };
    this.tag = `v${version}`;
    this.prerelease = prerelease || channel !== 'stable' || version.includes('-');
    this.dir = mkdtempSync(join(tmpdir(), 'mirror-'));
    const url = `https://x-access-token:${process.env.MIRROR_TOKEN}@github.com/${config.repo}.git`;
    run('git', ['clone', '--depth', '1', url, this.dir]);
    run('git', ['-C', this.dir, 'config', 'user.name', 'dnaforge-release']);
    run('git', ['-C', this.dir, 'config', 'user.email', 'release@dnaforge.com']);
  }
  gh(args, allowFailure = false) {
    return run('gh', [...args, '--repo', this.config.repo], { env: this.env, allowFailure });
  }
  payloadBaseUrl() {
    return `https://github.com/${this.config.repo}/releases/download/${this.tag}`;
  }
  uploadOnce(files) {
    const view = this.gh(['release', 'view', this.tag, '--json', 'isDraft,apiUrl'], true);
    let release = view.status === 0 ? JSON.parse(view.stdout) : null;
    if (release) {
      const list = run('gh', ['api', `${release.apiUrl}/assets?per_page=100`], { env: this.env });
      release.assets = JSON.parse(list.stdout);
    } else {
      this.gh([
        'release',
        'create',
        this.tag,
        '--draft',
        '--title',
        this.tag,
        '--notes',
        'Desktop update payloads.',
        ...(this.prerelease ? ['--prerelease'] : []),
      ]);
      release = { isDraft: true, assets: [] };
    }
    for (const { name, path, sha256 } of files) {
      const asset = release.assets.find((a) => a.name === name);
      if (asset) {
        if (asset.digest && asset.digest !== `sha256:${sha256}`) {
          throw new Error(`mirror ${name} exists with different bytes`);
        }
        continue;
      }
      if (!release.isDraft) {
        throw new Error(
          `mirror release ${this.tag} is published and immutable but lacks ${name}; publish a new version`
        );
      }
      this.gh(['release', 'upload', this.tag, path]);
    }
    if (release.isDraft) this.gh(['release', 'edit', this.tag, '--draft=false']);
  }
  markLatest() {
    this.gh(['release', 'edit', this.tag, '--prerelease=false', '--latest']);
  }
  read(path) {
    const full = join(this.dir, 'docs', path);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  }
  write(changes, message) {
    for (const [path, text] of Object.entries(changes)) {
      const full = join(this.dir, 'docs', path);
      run('mkdir', ['-p', join(full, '..')]);
      if (text === null) run('rm', ['-f', full]);
      else writeFileSync(full, text);
    }
    run('git', ['-C', this.dir, 'add', '-A', 'docs']);
    if (
      run('git', ['-C', this.dir, 'diff', '--cached', '--quiet'], { allowFailure: true }).status ===
      0
    )
      return;
    run('git', ['-C', this.dir, 'commit', '-m', message]);
    run('git', ['-C', this.dir, 'push', 'origin', 'HEAD:main']);
  }
  readPublic(path, { fresh = false } = {}) {
    return fetchPublicText(`${this.config.pagesUrl}/${path}${freshSuffix(fresh)}`);
  }
}

export class MirrorPlan {
  constructor(version, channel, { r2, prerelease = false, config = mirrorConfig(), clone = true } = {}) {
    assert.ok(r2?.dryRun, 'A mirror plan records only into a dry-run prefix');
    this.r2 = r2;
    this.config = config;
    this.tag = `v${version}`;
    this.prerelease = prerelease || channel !== 'stable' || version.includes('-');
    this.dir = mkdtempSync(join(tmpdir(), 'mirror-plan-'));
    if (clone)
      run('git', ['clone', '--depth', '1', `https://github.com/${config.repo}.git`, this.dir]);
  }
  log(message) {
    console.log(`[dry-run] mirror ${this.config.repo}: ${message}`);
  }
  payloadBaseUrl() {
    return `https://github.com/${this.config.repo}/releases/download/${this.tag}`;
  }
  uploadOnce(files) {
    const key = `mirror-plan/releases/${this.tag}.json`;
    const stored = this.r2.get(key);
    const release = stored ? JSON.parse(stored.text) : { prerelease: this.prerelease, assets: {} };
    for (const { name, sha256 } of files) {
      if (release.assets[name]) {
        if (release.assets[name] !== sha256) throw new Error(`mirror ${name} exists with different bytes`);
        continue;
      }
      if (stored) throw new Error(`mirror release ${this.tag} is published and immutable but lacks ${name}`);
      release.assets[name] = sha256;
      this.log(`would upload ${name} sha256=${sha256} to release ${this.tag}`);
    }
    if (!stored) {
      this.log(`would publish release ${this.tag}${this.prerelease ? ' as a prerelease' : ''}`);
      this.r2.putText(key, `${JSON.stringify(release, null, 2)}\n`);
    }
  }
  markLatest() {
    const key = `mirror-plan/releases/${this.tag}.json`;
    const stored = this.r2.get(key);
    assert.ok(stored, `mirror release plan ${this.tag} is missing`);
    this.log(`would mark release ${this.tag} as the latest full release`);
    this.r2.putText(key, `${JSON.stringify({ ...JSON.parse(stored.text), prerelease: false, latest: true }, null, 2)}\n`, stored.etag);
  }
  overlayKey(path) {
    return `mirror-plan/docs/${path}`;
  }
  read(path) {
    const overlay = this.r2.get(this.overlayKey(path));
    if (overlay) {
      const value = JSON.parse(overlay.text);
      return value.deleted ? null : value.text;
    }
    const full = join(this.dir, 'docs', path);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  }
  write(changes, message) {
    for (const [path, text] of Object.entries(changes)) {
      if (this.read(path) === text) continue;
      const key = this.overlayKey(path);
      const current = this.r2.head(key);
      this.r2.putText(key, JSON.stringify(text === null ? { deleted: true } : { text }), current?.ETag);
      this.log(
        `would ${text === null ? 'delete' : 'write'} docs/${path}${
          text === null ? '' : ` sha256=${createHash('sha256').update(text).digest('hex')}`
        } (${message})`
      );
    }
  }
  async readPublic(path) {
    return this.read(path);
  }
}

export function createMirror(target, version, channel, options = {}) {
  return target.dryRun
    ? new MirrorPlan(version, channel, { ...options, r2: options.r2 })
    : new Mirror(version, channel, options);
}

export async function verifyAuthorities(
  expected,
  { r2, mirror },
  { attempts = 40, delayMs = 15_000, cacheBust = false } = {}
) {
  let failure;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      for (const [authority, store] of [
        ['r2', r2],
        ['mirror', mirror],
      ]) {
        for (const [key, text] of Object.entries(expected[authority] ?? {})) {
          for (const fresh of cacheBust ? [false, true] : [false]) {
            assert.equal(
              await store.readPublic(key, { fresh }),
              text,
              `Public ${authority} state differs: ${key}`
            );
          }
        }
      }
      return;
    } catch (error) {
      failure = error;
      if (attempt + 1 < attempts) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw failure;
}

export function parseArgs(argv) {
  const args = { rollback: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--rollback') args.rollback = true;
    else if (['--channel', '--version', '--dir'].includes(key)) args[key.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${key}`);
  }
  if (!CHANNELS.includes(args.channel))
    throw new Error(`--channel must be one of ${CHANNELS.join(', ')}`);
  if (!/^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(args.version ?? ''))
    throw new Error('--version is malformed');
  if (!args.dir) throw new Error('--dir is required');
  return args;
}

export async function moveChannelManifests({
  channel,
  version,
  rollback,
  next,
  extra,
  r2,
  mirror,
  verify = (expected) => verifyAuthorities(expected, { r2, mirror }),
  expectedPrevious,
}) {
  const r2Manifests = { ...next.r2, ...extra };
  const previous = { r2: {}, mirror: {} };
  for (const key of Object.keys(r2Manifests)) previous.r2[key] = r2.get(key);
  for (const key of Object.keys(next.mirror)) previous.mirror[key] = mirror.read(key);
  if (expectedPrevious) {
    const actual = JSON.stringify({
      r2: Object.fromEntries(
        Object.entries(previous.r2).map(([key, old]) => [key, old?.text ?? null])
      ),
      mirror: previous.mirror,
    });
    const expected = JSON.stringify({
      r2: Object.fromEntries(
        Object.keys(previous.r2).map((key) => [key, expectedPrevious.r2[key]?.text ?? null])
      ),
      mirror: Object.fromEntries(
        Object.keys(previous.mirror).map((key) => [key, expectedPrevious.mirror[key] ?? null])
      ),
    });
    if (actual !== expected)
      throw new Error('Stable authorities changed after native update admission');
  }
  for (const feed of Object.keys(next.r2)) {
    const current = previous.r2[feed] && parse(previous.r2[feed].text)?.version;
    if (current && compareVersions(version, current) < 0 && !rollback) {
      throw new Error(
        `${channel} serves ${current}; moving it back to ${version} needs --rollback`
      );
    }
  }
  try {
    for (const [feed, text] of Object.entries(r2Manifests)) {
      if (previous.r2[feed]?.text !== text) r2.putText(feed, text, previous.r2[feed]?.etag);
    }
    mirror.write(next.mirror, `${channel}: DNAForge ${version}`);
    await verify({ r2: r2Manifests, mirror: next.mirror });
  } catch (error) {
    console.error(`publish failed, restoring the previous ${channel} manifests: ${error.message}`);
    for (const [feed, old] of Object.entries(previous.r2)) {
      const now = r2.get(feed);
      if (old && now?.text !== old.text) r2.putText(feed, old.text, now?.etag);
      if (!old && now) r2.remove(feed);
    }
    mirror.write(
      Object.fromEntries(Object.entries(previous.mirror)),
      `${channel}: restore after failed publish of ${version}`
    );
    throw error;
  }
}

export async function stagePayloads({ r2, mirror, version, channel, payloads }) {
  for (const p of payloads) r2.putOnce(`desktop/${version}/${p.name}`, p.path, p.sha256);
  if (channel === 'stable') {
    for (const p of payloads.filter((x) => /\.(dmg|exe)$/.test(x.name)))
      r2.putOnce(`v${version}/${downloadName(p.name, version)}`, p.path, p.sha256);
  }
  mirror.uploadOnce(payloads);
  for (const p of payloads) {
    if ((await r2.sha256Public(`desktop/${version}/${p.name}`)) !== p.sha256)
      throw new Error(`R2 read-back digest mismatch for ${p.name}`);
    if (r2.dryRun) continue;
    const url = `${mirror.payloadBaseUrl()}/${encodeURIComponent(p.name)}`;
    if ((await sha256Url(url)) !== p.sha256) throw new Error(`read-back digest mismatch for ${url}`);
  }
  console.log(
    r2.dryRun
      ? `payloads verified in the dry-run prefix (${payloads.length} files); mirror uploads were planned, not made`
      : `payloads verified on both authorities (${payloads.length} files)`
  );
}

export function channelManifests(channel, dir, version, r2PayloadBase, mirrorPayloadBase) {
  const next = { r2: {}, mirror: {} };
  for (const [feed, built] of Object.entries(feedFiles(channel))) {
    const text = readFileSync(join(dir, built), 'utf8');
    next.r2[feed] = rewriteManifest(text, r2PayloadBase, version);
    next.mirror[feed] = rewriteManifest(text, mirrorPayloadBase, version);
  }
  return next;
}

async function main() {
  const { channel, version, dir, rollback } = parseArgs(process.argv.slice(2));
  const target = publicationTarget();
  assertPublishableVersion(target, version);
  if (target.dryRun) console.log(`DRY RUN: every write goes to ${target.bucket}/${target.prefix}`);
  const payloads = await verifiedPayloads(dir, version);
  const r2 = new R2(target);
  const native = channel === 'stable' ? await import('./desktop-native-release.mjs') : null;
  const nativeAcceptance = native
    ? await native.requireCanaryAcceptance({ r2, version, dir })
    : null;
  const mirror = createMirror(target, version, channel, { r2 });
  await stagePayloads({ r2, mirror, version, channel, payloads });

  const next = channelManifests(
    channel,
    dir,
    version,
    `${r2.publicUrl}/desktop/${version}`,
    mirror.payloadBaseUrl()
  );
  const extra = {};
  if (nativeAcceptance) {
    for (const authority of ['r2', 'mirror']) {
      for (const [key, text] of Object.entries(next[authority])) {
        if (nativeAcceptance.production[authority][key] !== text)
          throw new Error(`Stable manifest differs from native-qualified candidate: ${key}`);
      }
    }
    extra['stable/latest.json'] = nativeAcceptance.production.r2['stable/latest.json'];
  }
  const nativePrevious = nativeAcceptance
    ? native.prepareProductionActivation({ transaction: nativeAcceptance, r2, mirror, next, extra })
    : undefined;
  await moveChannelManifests({
    channel,
    version,
    rollback,
    next,
    extra,
    r2,
    mirror,
    expectedPrevious: nativePrevious,
  });
  console.log(
    target.dryRun
      ? `DRY RUN: ${channel} manifests moved to ${version} inside ${target.prefix}; mirror changes were planned only`
      : `${channel} now serves DNAForge ${version} on both authorities`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
