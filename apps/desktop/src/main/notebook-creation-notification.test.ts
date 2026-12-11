// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { NativeNotebookWorkingCopyOwner } from './notebook-document-owner';
import { createNotebookPackageFixture } from './__tests__/notebook-package-fixture';
import type { NotebookDocumentSnapshot } from '../shared/notebook-document';

it.each(['private', 'public'] as const)(
  'publishes a %s creation only after native publication settles',
  async (route) => {
    const fixture = await createNotebookPackageFixture('book', 'Book', {
      type: 'doc',
      content: [],
    });
    const snapshot = await fixture.inspect();
    const publication = Promise.withResolvers<NotebookDocumentSnapshot>();
    const owner = new NativeNotebookWorkingCopyOwner({
      ...fixture.options,
      create: () => publication.promise,
    });
    const changed = vi.fn();
    owner.subscribe(changed);
    const pending =
      route === 'private'
        ? owner.create({ title: 'Book', workspaceRoot: '/project', requestId: 'creation' })
        : owner.executePublic({
            operation: { kind: 'create', title: 'Book', destinationProject: '/project' },
            requestId: 'creation',
          });
    expect(changed).not.toHaveBeenCalled();
    publication.resolve(snapshot);
    await pending;
    expect(changed).toHaveBeenCalledExactlyOnceWith(snapshot);
  }
);
