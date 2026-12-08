import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serializeNotebookMarkdown } from '../../db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../db/notebook-package';

export async function writeNotebookSyncPackage(
  workspaceRoot: string,
  title: string,
  id: string,
  { text = title, updatedAt = '2026-08-25T00:00:00.000Z' } = {}
): Promise<void> {
  const packageRoot = join(workspaceRoot, title);
  const canonical = serializeNotebookMarkdown({
    identity: { id, title, formatVersion: 2 },
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    },
  });
  await mkdir(join(packageRoot, '.forge', 'blocks'), { recursive: true });
  await writeFile(join(packageRoot, `${title}.md`), canonical.markdown, 'utf8');
  for (const payload of canonical.payloads) {
    await writeFile(join(packageRoot, payload.relativePath), payload.content, 'utf8');
  }
  await writeFile(
    join(packageRoot, '.forge', 'notebook.json'),
    serializeNotebookPackageMetadata(
      buildNotebookPackageMetadata({
        id,
        title,
        markdownFileName: `${title}.md`,
        updatedAt,
      })
    ),
    'utf8'
  );
}

export async function writeNotebookWithLegacyCopy(root: string): Promise<void> {
  const packageRoot = join(root, 'Lab notes');
  const canonical = serializeNotebookMarkdown({
    identity: { id: 'page-dual', title: 'Lab notes', formatVersion: 2 },
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  });
  await mkdir(join(packageRoot, '.forge', 'migrations'), { recursive: true });
  await writeFile(join(packageRoot, 'Lab notes.md'), canonical.markdown, 'utf8');
  await writeFile(join(packageRoot, '.forge', 'migrations', 'legacy.json'), '{}', 'utf8');
  await writeFile(
    join(packageRoot, '.forge', 'notebook.json'),
    serializeNotebookPackageMetadata(
      buildNotebookPackageMetadata({
        id: 'page-dual',
        title: 'Lab notes',
        markdownFileName: 'Lab notes.md',
        updatedAt: '2026-08-25T00:00:00.000Z',
        migration: {
          fromFormatVersion: 1,
          completedAt: '2026-08-25T00:00:00.000Z',
          archivePath: 'migrations/legacy.json',
          sourceShape: 'legacy-wpnote',
        },
      })
    ),
    'utf8'
  );
  await writeFile(
    join(root, 'old-copy.wpnote.json'),
    JSON.stringify({
      schema: 'waypoint.notebook.v1',
      kind: 'notebook',
      id: 'page-dual',
      title: 'Old copy',
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      storage: { type: 'database', table: 'pages', id: 'page-dual' },
      updatedAt: '2026-08-24T00:00:00.000Z',
    }),
    'utf8'
  );
}

export async function writeDuplicateNotebookId(root: string): Promise<void> {
  await writeNotebookSyncPackage(root, 'Notebook package', 'shared-mixed-id');
  await mkdir(join(root, 'archive'), { recursive: true });
  await writeFile(
    join(root, 'archive', 'old.wpnote.json'),
    legacyNotebookFile('shared-mixed-id', 'Old loose notebook'),
    'utf8'
  );
}

export function legacyNotebookFile(id: string, title: string): string {
  return `${JSON.stringify({
    schema: 'waypoint.notebook.v1',
    kind: 'notebook',
    id,
    title,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    storage: { type: 'database', table: 'pages', id },
    updatedAt: '2026-08-24T00:00:00.000Z',
  })}\n`;
}
