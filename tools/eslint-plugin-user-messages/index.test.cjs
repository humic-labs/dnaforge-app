const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const plugin = require('./index.cjs');

test('approved-text resolves workspace-relative paths without relying on plugin install location', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-plugin-user-messages-'));
  try {
    fs.writeFileSync(path.join(workspaceRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    const nestedDir = path.join(workspaceRoot, 'apps', 'web', 'app');
    fs.mkdirSync(nestedDir, { recursive: true });
    const targetFile = path.join(nestedDir, 'page.tsx');
    const source = `export function View({ error }: { error: Error }) { return <p>{error.message}</p>; }\n`;
    const reports = [];
    const rule = plugin.rules['approved-text'].create({
      getCwd: () => path.join(workspaceRoot, 'apps', 'web'),
      getFilename: () => targetFile,
      getSourceCode: () => ({ text: source }),
      report(entry) {
        reports.push(entry);
      },
    });
    rule.Program();
    assert.equal(reports.length, 1);
    assert.equal(reports[0].messageId, 'boundary');
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('approved-text works when copied into an external node_modules directory', () => {
  const externalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-plugin-external-'));
  try {
    const installedDir = path.join(externalRoot, 'node_modules', 'eslint-plugin-user-messages');
    fs.mkdirSync(installedDir, { recursive: true });
    fs.symlinkSync(
      path.dirname(require.resolve('typescript/package.json')),
      path.join(externalRoot, 'node_modules', 'typescript')
    );
    fs.copyFileSync(path.join(__dirname, 'index.cjs'), path.join(installedDir, 'index.cjs'));
    fs.copyFileSync(
      path.join(__dirname, 'user-message-rule.cjs'),
      path.join(installedDir, 'user-message-rule.cjs')
    );
    const externalPlugin = require(path.join(installedDir, 'index.cjs'));
    const reports = [];
    const rule = externalPlugin.rules['approved-text'].create({
      cwd: externalRoot,
      filename: path.join(externalRoot, 'apps', 'desktop', 'src', 'View.tsx'),
      sourceCode: { text: `export function View({ err }: { err: Error }) { return <div>{err.message}</div>; }\n` },
      report(entry) {
        reports.push(entry);
      },
    });
    rule.Program();
    assert.equal(reports.length, 1);
    assert.equal(reports[0].messageId, 'boundary');
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
  }
});
