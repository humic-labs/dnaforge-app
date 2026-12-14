import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  assertSameBundle,
  bundleInventory,
  createVerifiedMacosContainer,
  retryHdiutilBusy,
  sha256File,
  verifyFinalZip,
} from './verified-macos-container.mjs';

function fixture(root) {
  const app = join(root, 'ContainerProbe.app');
  const contents = join(app, 'Contents');
  mkdirSync(join(contents, 'Resources'), { recursive: true });
  mkdirSync(join(contents, 'MacOS'));
  writeFileSync(join(contents, 'Resources', 'é.txt'), 'signed resource\n');
  symlinkSync('é.txt', join(contents, 'Resources', 'current'));
  writeFileSync(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.dnaforge.container-probe</string><key>CFBundleExecutable</key><string>ContainerProbe</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string></dict></plist>`
  );
  return app;
}

test('DMG creation retries only while hdiutil reports the volume busy', () => {
  const busy = new Error('hdiutil failed: 1\nhdiutil: create failed - Resource busy\n');
  const sleeps = [];
  let cleanups = 0;
  let calls = 0;
  const result = retryHdiutilBusy(
    () => {
      calls += 1;
      if (calls < 3) throw busy;
      return 'created';
    },
    { delayMs: 10, sleep: (ms) => sleeps.push(ms), beforeRetry: () => (cleanups += 1) }
  );
  assert.equal(result, 'created');
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(cleanups, 2);

  let other = 0;
  assert.throws(
    () =>
      retryHdiutilBusy(
        () => {
          other += 1;
          throw new Error('hdiutil failed: 1\nhdiutil: create failed - No space left on device');
        },
        { sleep: () => assert.fail('must not wait on a non-busy failure') }
      ),
    /No space left/
  );
  assert.equal(other, 1);

  let exhausted = 0;
  assert.throws(
    () =>
      retryHdiutilBusy(
        () => {
          exhausted += 1;
          throw busy;
        },
        { attempts: 3, sleep: () => {} }
      ),
    /Resource busy/
  );
  assert.equal(exhausted, 3);
});

test('container inventory rejects changed bytes, symlinks, permissions, and missing entries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dnaforge-container-inventory-test-'));
  try {
    const app = fixture(root);
    const before = await bundleInventory(app);
    assertSameBundle(before, await bundleInventory(app));
    const cases = [
      (copy) => writeFileSync(join(copy, 'Contents/Resources/é.txt'), 'changed'),
      (copy) => {
        unlinkSync(join(copy, 'Contents/Resources/current'));
        symlinkSync('../Info.plist', join(copy, 'Contents/Resources/current'));
      },
      (copy) => chmodSync(join(copy, 'Contents/Resources/é.txt'), 0o700),
      (copy) => unlinkSync(join(copy, 'Contents/Resources/é.txt')),
    ];
    for (const [index, mutate] of cases.entries()) {
      const copy = join(root, `Changed${index}.app`);
      cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
      mutate(copy);
      const after = await bundleInventory(copy);
      assert.throws(() => assertSameBundle(before, after), /changed signed bundle entries/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('final ZIP check rejects rewritten bytes, a different source, and non-notarized proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dnaforge-final-zip-test-'));
  try {
    const zip = join(root, 'fixture.zip');
    const proofPath = join(root, 'proof.json');
    const context = { sourceSha: 'a'.repeat(40), workflowSha: 'b'.repeat(40) };
    writeFileSync(zip, 'verified archive fixture');
    const proof = {
      schema: 'dnaforge.macos-container-integrity.v1',
      notarizedAppRequired: true,
      ...context,
      zipSha256: await sha256File(zip),
    };
    writeFileSync(proofPath, JSON.stringify(proof));
    await verifyFinalZip(proofPath, zip, context);
    await assert.rejects(verifyFinalZip(proofPath, zip, { ...context, sourceSha: 'c'.repeat(40) }));
    await assert.rejects(
      verifyFinalZip(proofPath, zip, { ...context, workflowSha: 'c'.repeat(40) })
    );
    writeFileSync(proofPath, JSON.stringify({ ...proof, notarizedAppRequired: false }));
    await assert.rejects(verifyFinalZip(proofPath, zip, context), /notarized app/);
    writeFileSync(proofPath, JSON.stringify(proof));
    writeFileSync(zip, 'electron-builder rewrote the archive');
    await assert.rejects(verifyFinalZip(proofPath, zip, context), /ZIP changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  'native container preserves a signed bundle through ZIP and mounted DMG and rejects tampering',
  { skip: process.platform !== 'darwin', timeout: 180_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'dnaforge-native-container-test-'));
    try {
      const app = fixture(root);
      const source = join(root, 'main.c');
      writeFileSync(source, 'int main(void) { return 0; }\n');
      execFileSync(
        '/usr/bin/xcrun',
        ['clang', source, '-o', join(app, 'Contents/MacOS/ContainerProbe')],
        { timeout: 30_000 }
      );
      execFileSync('/usr/bin/codesign', ['--sign', '-', '--force', '--options', 'runtime', app], {
        timeout: 30_000,
      });
      const proof = await createVerifiedMacosContainer({
        appPath: app,
        dmgPath: join(root, 'probe.dmg'),
        zipPath: join(root, 'probe.zip'),
        identity: { hash: '-', name: 'local test only' },
        requireNotarization: false,
        volumeName: 'DNAForge Container Probe',
      });
      assert.equal(proof.mountedSignature, 'valid');
      assert.equal(proof.zipSignature, 'valid');
      assert.equal(
        proof.notarizedAppRequired,
        false,
        'fixture proof must never claim Apple notarization'
      );
      assert.match(proof.dmgSha256BeforeStapling, /^[0-9a-f]{64}$/);
      writeFileSync(join(app, 'Contents/Resources/é.txt'), 'tampered after signing');
      await assert.rejects(
        createVerifiedMacosContainer({
          appPath: app,
          dmgPath: join(root, 'tampered.dmg'),
          zipPath: join(root, 'tampered.zip'),
          identity: { hash: '-', name: 'local test only' },
          requireNotarization: false,
        }),
        /codesign failed/
      );
      assert.equal(existsSync(join(root, 'tampered.dmg')), false);
      assert.equal(existsSync(join(root, 'tampered.zip')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);
