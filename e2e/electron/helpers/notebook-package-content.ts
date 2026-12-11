import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
  serializeNotebookMarkdown,
} from '../../../apps/desktop/src/db/notebook-markdown-codec';
import { notebookPackagePaths } from '../../../apps/desktop/src/db/notebook-package';

/** Read a notebook package from its Markdown file and the block payloads that file names. */
export function readNotebookPackage(packageRoot: string) {
  const markdown = readFileSync(notebookPackagePaths(packageRoot).markdownPath, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((relativePath) => [
      relativePath,
      readFileSync(join(packageRoot, relativePath), 'utf8'),
    ])
  );
  return parseNotebookMarkdown({ markdown, payloads });
}

/** The attributes of every reference chip in a notebook package, in document order. */
export function notebookPackageMentions<T = Record<string, unknown>>(packageRoot: string): T[] {
  const found: T[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const current = node as { type?: string; attrs?: T; content?: unknown };
    if (current.type === 'mention' && current.attrs) found.push(current.attrs);
    walk(current.content);
  };
  walk(readNotebookPackage(packageRoot).content);
  return found;
}

/** Replace a notebook package's content, writing its Markdown and block payloads. */
export function writeNotebookPackageContent(
  packageRoot: string,
  content: ReturnType<typeof readNotebookPackage>['content']
): void {
  const current = readNotebookPackage(packageRoot);
  const serialized = serializeNotebookMarkdown({
    identity: { id: current.id, title: current.title, formatVersion: current.formatVersion },
    content,
    preservedPreamble: current.preservedPreamble,
    preservedTitleProjection: current.preservedTitleProjection,
  });
  writeFileSync(notebookPackagePaths(packageRoot).markdownPath, serialized.markdown);
  for (const payload of serialized.payloads) {
    const path = join(packageRoot, payload.relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, payload.content);
  }
}
