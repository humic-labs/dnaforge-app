import assert from 'node:assert/strict';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import {
  NATIVE_PLATFORMS,
  bindState,
  readState,
  digest,
  deriveRolloutId,
  manifestIdentity,
  assertApprovedPredecessor,
  assertAuthorityParity,
  exactCanary,
  requireNativeJobs,
  restoreNativeTransition,
  createNativeTransaction,
  loadNativeTransaction,
} from './desktop-native-release-state.mjs';

const checksum = Buffer.alloc(64, 7).toString('base64');
const manifest = (base, overrides = {}) =>
  stringify({
    version: '2.1.0',
    files: [{ url: `${base}/app.zip`, sha512: checksum, size: 123 }],
    path: `${base}/app.zip`,
    sha512: checksum,
    ...overrides,
  });

test('candidate admission compares versions, bytes and selectors across both live authorities', () => {
  const first = manifest('https://primary.example');
  const second = manifest('https://fallback.example');
  assert.equal(assertAuthorityParity(first, second, '2.1.1').version, '2.1.0');
  assert.throws(() => assertAuthorityParity(first, second, '2.1.0'), /not newer/);
  assert.equal(assertAuthorityParity(first, second, '2.1.1-rc.3').version, '2.1.0');
  assert.throws(() => assertAuthorityParity(first, second, '2.1.0-rc.3'), /not newer/);
  assert.throws(() => assertAuthorityParity(first, second, '2.1.1-beta.1'), /malformed/);
  assert.throws(
    () =>
      assertAuthorityParity(
        first,
        manifest('https://fallback.example', { version: '2.0.9' }),
        '2.1.1'
      ),
    /disagree/
  );
  assert.throws(
    () => manifestIdentity(manifest('https://fallback.example', { stagingPercentage: 0 })),
    /selector/
  );
  assert.throws(
    () => manifestIdentity(manifest('https://fallback.example', { sha512: 'wrong' })),
    /disagrees/
  );
});

function manifestWithPrimary(base, primaryIndex) {
  const files = [
    { url: `${base}/app.zip`, sha512: checksum, size: 123 },
    { url: `${base}/compatibility.zip`, sha512: Buffer.alloc(64, 8).toString('base64'), size: 456 },
  ];
  const selected = files[primaryIndex];
  return manifest(base, { files, path: selected.url, sha512: selected.sha512 });
}

test('candidate admission requires both update feeds to select the same primary file', () => {
  const primary = manifestWithPrimary('https://primary.example', 0);
  const fallback = manifestWithPrimary('https://fallback.example', 1);
  assert.throws(() => assertAuthorityParity(primary, fallback, '2.1.1'), /disagree/);
  assert.doesNotThrow(() =>
    assertAuthorityParity(manifestWithPrimary('https://primary.example', 1), fallback, '2.1.1')
  );
});

test('the prepared predecessor binds the selected file', () => {
  const approved = manifestIdentity(manifestWithPrimary('https://primary.example', 0));
  const observed = manifestIdentity(manifestWithPrimary('https://fallback.example', 0));
  const differentPrimary = manifestIdentity(manifestWithPrimary('https://fallback.example', 1));
  assert.doesNotThrow(() => assertApprovedPredecessor(observed, approved));
  assert.throws(
    () => assertApprovedPredecessor(differentPrimary, approved),
    /changed after the plan was prepared/
  );
});

test('an exact canary has only the hashed test identity and preserves payload checksums', () => {
  const value = exactCanary(manifest('https://primary.example'), digest('isolated-test-profile'));
  assert.match(value, new RegExp(digest('isolated-test-profile')));
  assert.equal(parse(value).stagingPercentage, 0);
  assert.ok(!value.includes('isolated-test-profile'));
  assert.ok(value.includes(checksum));
});

test('missing, skipped, unfinished or failed native lanes can never certify release', () => {
  const jobs = NATIVE_PLATFORMS.map((platform, id) => ({
    id,
    name: `Proof / native-production-${platform}`,
    status: 'completed',
    conclusion: 'success',
  }));
  assert.equal(requireNativeJobs(jobs, 'production').length, 3);
  assert.throws(() => requireNativeJobs(jobs.slice(1), 'production'), /missing/);
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'neutral']) {
    assert.throws(
      () => requireNativeJobs([{ ...jobs[0], conclusion }, ...jobs.slice(1)], 'production'),
      /failed/
    );
  }
  assert.throws(
    () =>
      requireNativeJobs([{ ...jobs[0], status: 'in_progress' }, ...jobs.slice(1)], 'production'),
    /unfinished/
  );
  assert.throws(() => requireNativeJobs([...jobs, jobs[0]], 'production'), /ambiguous/);
  const canary = jobs.map((job) => ({ ...job, name: job.name.replace('production', 'canary') }));
  assert.throws(() => requireNativeJobs(canary, 'canary'), /restore/);
});

test('a dry run certifies only when every installed-update lane was skipped', () => {
  const restore = { id: 9, name: 'Proof / native-canary-restore', status: 'completed', conclusion: 'success' };
  const skipped = NATIVE_PLATFORMS.map((platform, id) => ({
    id,
    name: `Proof / native-canary-${platform}`,
    status: 'completed',
    conclusion: 'skipped',
  }));
  const receipt = requireNativeJobs([...skipped, restore], 'canary', { lanes: 'not-exercised' });
  assert.deepEqual(
    receipt.map((job) => job.conclusion),
    ['not-exercised', 'not-exercised', 'not-exercised', 'success']
  );
  assert.equal(requireNativeJobs([], 'production', { lanes: 'not-exercised' }).length, 3);
  assert.throws(
    () =>
      requireNativeJobs([{ ...skipped[0], conclusion: 'success' }, restore], 'canary', {
        lanes: 'not-exercised',
      }),
    /ran in a dry run/
  );
  assert.throws(() => requireNativeJobs(skipped, 'canary', { lanes: 'not-exercised' }), /restore/);
});

test('the canary rollout ID is a stable admitted install ID that only the key holder can derive', () => {
  const key = 'k'.repeat(48);
  const binding = 'a'.repeat(64);
  const id = deriveRolloutId(key, '123-1', binding);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(deriveRolloutId(key, '123-1', binding), id);
  assert.notEqual(deriveRolloutId(key, '123-2', binding), id);
  assert.notEqual(deriveRolloutId(key, '123-1', 'b'.repeat(64)), id);
  assert.notEqual(deriveRolloutId('j'.repeat(48), '123-1', binding), id);
  assert.throws(() => deriveRolloutId('short', '123-1', binding), /rollout key/);
  assert.throws(() => deriveRolloutId(undefined, '123-1', binding), /rollout key/);
});

test('a bound native receipt cannot be edited after certification', () => {
  const value = bindState({ schema: 'dnaforge.native-release.v1', version: '2.1.1' });
  assert.equal(readState(JSON.stringify(value)).version, '2.1.1');
  assert.throws(() => readState(JSON.stringify({ ...value, version: '2.1.2' })), /binding changed/);
});

test('native transactions carry only the rollout ID hash and refuse a plan holding the ID', () => {
  const plan = bindState({ schema: 'dnaforge.native-release.v1', id: '123-1' });
  const rolloutId = deriveRolloutId('k'.repeat(48), plan.id, plan.bindingSha256);
  const transaction = createNativeTransaction(plan, {}, {}, digest(rolloutId));
  assert.ok(!JSON.stringify(transaction).includes(rolloutId));
  assert.equal(transaction.rolloutIdSha256, digest(rolloutId));
  assert.equal(transaction.planBinding, plan.bindingSha256);
  assert.equal(readState(JSON.stringify(transaction)).planBinding, plan.bindingSha256);
  assert.throws(
    () => createNativeTransaction({ ...plan, rolloutId }, {}, {}, digest(rolloutId)),
    /must not carry the rollout ID/
  );
});

test('restoration recovers its bound predecessor snapshot when either authority is unavailable', () => {
  const plan = { id: '123-1', bindingSha256: 'approved-candidate' };
  const transaction = bindState({
    schema: 'dnaforge.native-release.v1',
    id: plan.id,
    planBinding: plan.bindingSha256,
  });
  const text = JSON.stringify(transaction);
  const unavailable = () => {
    throw new Error('authority unavailable');
  };
  for (const adapters of [
    { r2: { get: unavailable }, mirror: { read: () => text } },
    { r2: { get: () => ({ text }) }, mirror: { read: unavailable } },
  ])
    assert.deepEqual(loadNativeTransaction(plan, adapters), transaction);
  assert.throws(
    () => loadNativeTransaction(plan, { r2: { get: unavailable }, mirror: { read: () => null } }),
    /could not be recovered/
  );
  assert.throws(
    () =>
      loadNativeTransaction(
        { ...plan, bindingSha256: 'foreign' },
        { r2: { get: () => ({ text }) } }
      ),
    /another candidate/
  );
});

function fixture({ foreign = false, r2Fails = false } = {}) {
  const state = { r2: 'candidate', mirror: foreign ? 'foreign-release' : 'candidate' };
  const writes = [];
  const transaction = {
    id: '123-1',
    previous: { r2: { feed: { text: 'previous', etag: 'old' } }, mirror: { feed: 'previous' } },
    canary: { r2: { feed: 'candidate' }, mirror: { feed: 'candidate' } },
    production: { r2: { feed: 'accepted' }, mirror: { feed: 'accepted' } },
  };
  const markers = {};
  const marker = { key: 'native-state', text: 'fresh-restore-marker' };
  const adapters = {
    marker,
    r2: {
      get: (key) =>
        key === 'feed'
          ? { text: state.r2, etag: 'current' }
          : { text: markers.r2 ?? null, etag: 'marker-current' },
      putText: (key, text, etag) => {
        if (key === marker.key) {
          writes.push('r2-marker');
          markers.r2 = text;
          return;
        }
        assert.equal(etag, 'current');
        writes.push('r2');
        if (r2Fails) throw new Error('R2 is unavailable');
        state.r2 = text;
      },
    },
    mirror: {
      read: (key) => (key === 'feed' ? state.mirror : (markers.mirror ?? null)),
      write: (next) => {
        writes.push('mirror');
        state.mirror = next.feed;
        markers.mirror = next[marker.key];
      },
    },
    verify: async (expected) => {
      assert.deepEqual(state, { r2: 'previous', mirror: 'previous' });
      assert.deepEqual(markers, { r2: marker.text, mirror: marker.text });
      assert.equal(expected.r2[marker.key], marker.text);
      assert.equal(expected.mirror[marker.key], marker.text);
    },
  };
  return { state, writes, transaction, adapters };
}

test('restoration uses current object identity and verifies both prior authorities', async () => {
  const value = fixture();
  await restoreNativeTransition(value.transaction, value.adapters);
  assert.deepEqual(value.state, { r2: 'previous', mirror: 'previous' });
  assert.deepEqual(value.writes, ['r2', 'r2-marker', 'mirror']);
});

test('foreign live state prevents any rollback writes', async () => {
  const value = fixture({ foreign: true });
  await assert.rejects(() => restoreNativeTransition(value.transaction, value.adapters), /Foreign/);
  assert.deepEqual(value.writes, []);
});

test('an origin failure still restores the other origin and never reports green', async () => {
  const value = fixture({ r2Fails: true });
  await assert.rejects(
    () => restoreNativeTransition(value.transaction, value.adapters),
    /restoration is incomplete/
  );
  assert.deepEqual(value.writes, ['r2', 'r2-marker', 'mirror']);
  assert.equal(value.state.mirror, 'previous');
  assert.equal(value.state.r2, 'candidate');
});

test('an unreadable mirror never prevents restoration of known-owned R2 state', async () => {
  const value = fixture();
  value.adapters.mirror.read = () => {
    throw new Error('GitHub is unavailable');
  };
  await assert.rejects(
    () => restoreNativeTransition(value.transaction, value.adapters),
    /restoration is incomplete/
  );
  assert.equal(value.state.r2, 'previous');
  assert.deepEqual(value.writes, ['r2', 'r2-marker']);
});

test('unreadable R2 never prevents restoration of known-owned mirror state', async () => {
  const value = fixture();
  value.adapters.r2.get = () => {
    throw new Error('R2 is unavailable');
  };
  await assert.rejects(
    () => restoreNativeTransition(value.transaction, value.adapters),
    /restoration is incomplete/
  );
  assert.equal(value.state.mirror, 'previous');
  assert.deepEqual(value.writes, ['mirror']);
});

test('restoration without a fresh public deployment marker fails before writing', async () => {
  const value = fixture();
  delete value.adapters.marker;
  await assert.rejects(
    () => restoreNativeTransition(value.transaction, value.adapters),
    /fresh public restoration marker/
  );
  assert.deepEqual(value.writes, []);
});
