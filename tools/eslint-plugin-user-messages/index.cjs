const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { inspectUserMessages } = require('./user-message-rule.cjs');

const workspaceRootCache = new Map();

function findWorkspaceRoot(startDir) {
  const visited = [];
  let current = startDir;
  while (true) {
    if (workspaceRootCache.has(current)) {
      const cached = workspaceRootCache.get(current);
      for (const dir of visited) workspaceRootCache.set(dir, cached);
      return cached;
    }
    visited.push(current);
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      for (const dir of visited) workspaceRootCache.set(dir, current);
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      for (const dir of visited) workspaceRootCache.set(dir, null);
      return null;
    }
    current = parent;
  }
}

function toRepoRelativePath(rawFilename, cwd) {
  if (!path.isAbsolute(rawFilename)) return rawFilename.replaceAll('\\', '/');
  const root = findWorkspaceRoot(path.dirname(rawFilename)) ?? cwd;
  return path.relative(root, rawFilename).replaceAll('\\', '/');
}

module.exports = {
  rules: {
    'approved-text': {
      meta: { type: 'problem', schema: [], messages: { boundary: '{{fix}}' } },
      create(context) {
        return {
          Program() {
            const cwd =
              typeof context.getCwd === 'function' ? context.getCwd() : context.cwd || process.cwd();
            const rawFilename =
              typeof context.getFilename === 'function' ? context.getFilename() : context.filename;
            const sourceText =
              typeof context.getSourceCode === 'function'
                ? context.getSourceCode().text
                : context.sourceCode.text;
            const filename = toRepoRelativePath(rawFilename, cwd);
            for (const finding of inspectUserMessages(sourceText, filename, ts)) {
              context.report({
                loc: { line: finding.line, column: finding.column - 1 },
                messageId: 'boundary',
                data: { fix: finding.fix },
              });
            }
          },
        };
      },
    },
  },
};
