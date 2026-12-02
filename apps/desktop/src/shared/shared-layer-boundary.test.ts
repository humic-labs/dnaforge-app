// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SHARED_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = dirname(SHARED_DIR);

const FORBIDDEN_TOP_LEVEL_LAYERS = new Set([
  'commands',
  'components',
  'context',
  'db',
  'dev',
  'feature-registry',
  'features',
  'hooks',
  'hosted',
  'keyboard',
  'lib',
  'main',
  'platform',
  'preload',
  'presentation',
  'services',
  'stores',
  'test',
  'utils',
]);

const SHARED_UI_ALLOWED_LAYERS = new Set(['components', 'lib', 'platform', 'utils']);

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(fullPath, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

describe('shared layer dependency boundary', () => {
  it('prevents upward imports from src/shared into higher application layers', () => {
    const violations: string[] = [];
    const importRe = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;

    for (const file of walkSourceFiles(SHARED_DIR)) {
      const relFile = relative(SRC_DIR, file).split(sep).join('/');
      const isSharedUiComponent = relFile.startsWith('shared/components/');
      const content = readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(content)) !== null) {
        const spec = match[1];
        if (spec.startsWith('@/')) {
          const topLayer = spec.slice(2).split('/')[0];
          if (
            FORBIDDEN_TOP_LEVEL_LAYERS.has(topLayer) &&
            !(isSharedUiComponent && SHARED_UI_ALLOWED_LAYERS.has(topLayer))
          ) {
            violations.push(`${relFile} -> ${spec}`);
          }
          continue;
        }
        if (!spec.startsWith('.')) continue;
        const resolved = normalize(join(dirname(file), spec));
        const relToSrc = relative(SRC_DIR, resolved).split(sep).join('/');
        if (relToSrc.startsWith('..')) continue;
        const topLayer = relToSrc.split('/')[0];
        if (
          FORBIDDEN_TOP_LEVEL_LAYERS.has(topLayer) &&
          !(isSharedUiComponent && SHARED_UI_ALLOWED_LAYERS.has(topLayer))
        ) {
          violations.push(`${relFile} -> ${relToSrc}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
