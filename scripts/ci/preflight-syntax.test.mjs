import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readCommittedSyntaxInput } from './preflight.mjs';

test('reads the complete generated manifest and retains the bounds for Git blobs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-syntax-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (args, input) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', input }).trim();
  git(['init', '--quiet', '--template=']);
  const manifest = 'packages/core/agent-tools/renderer-tool-manifest.json';
  const ordinary = 'ordinary.json';
  const manifestJson = (size) =>
    JSON.stringify({ schema: 1, value: 'x'.repeat(size), marker: 'end of input' });
  function stage(file, text) {
    const blob = git(['hash-object', '-w', '--stdin'], text);
    git(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`]);
  }
  const bytes = manifestJson(2_660_000);
  stage(manifest, bytes);
  stage(ordinary, bytes);
  const tree = git(['write-tree']);
  const input = readCommittedSyntaxInput(root, tree, manifest);
  assert.equal(input, bytes);
  assert.equal(JSON.parse(input).marker, 'end of input');
  assert.throws(() => readCommittedSyntaxInput(root, tree, ordinary), /Syntax input too large/u);

  stage(manifest, manifestJson(4 * 1024 * 1024));
  assert.throws(
    () => readCommittedSyntaxInput(root, git(['write-tree']), manifest),
    /Syntax input too large/u
  );
});
