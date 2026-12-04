import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../db/notebook-markdown-codec';
import {
  NOTEBOOK_PACKAGE_FORMAT_VERSION,
  notebookPackagePaths,
  parseNotebookPackageMetadata,
} from '../db/notebook-package';

export function readBundledSampleNotebook(packageRoot: string): {
  id: string;
  title: string;
  content: JSONContent;
} {
  const paths = notebookPackagePaths(packageRoot);
  const metadata = parseNotebookPackageMetadata(readFileSync(paths.metaPath, 'utf8'));
  const markdown = readFileSync(join(packageRoot, metadata.authority.path), 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((path) => [
      path,
      readFileSync(join(packageRoot, path), 'utf8'),
    ])
  );
  const parsed = parseNotebookMarkdown({
    markdown,
    payloads,
    expected: {
      id: metadata.id,
      title: metadata.title,
      formatVersion: NOTEBOOK_PACKAGE_FORMAT_VERSION,
    },
  });
  return { id: parsed.id, title: parsed.title, content: parsed.content as JSONContent };
}
