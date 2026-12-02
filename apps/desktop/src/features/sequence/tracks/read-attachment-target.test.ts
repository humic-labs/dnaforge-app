// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { useCanvasStore } from '../../canvas/public/store';
import { trackViewFixture } from '../../../shared/track-view-fixture';
import { captureReadAttachmentTarget } from './read-attachment-target';

it('keeps an in-flight attachment on its original tab as the first edit saves and another reference tab opens', () => {
  const canvas = useCanvasStore.getState();
  canvas.reset();
  const reference = {
    kind: 'import-source-sequence',
    documentId: 'sample',
    sourcePath: '/sample.ab1',
  } as const;
  const raw = {
    type: 'sequence',
    entityId: reference.documentId,
    sequenceDocument: reference,
    label: 'Sample',
  } as const;
  const tab = canvas.openTab('main', raw);
  const first = captureReadAttachmentTarget(reference.documentId);
  expect(first.ownerId).toBe(tab);
  const document = {
    ...trackViewFixture(),
    sequenceView: {
      reference,
      attachments: [],
      layout: { version: 1 as const, rows: [], tracks: {} },
    },
  };
  canvas.retargetTab(
    'main',
    tab,
    { type: 'sequence', sequenceDocument: reference },
    { trackView: { document, path: '/view.json', revision: 'a'.repeat(64) } }
  );
  expect(captureReadAttachmentTarget(reference.documentId).ownerId).toBe(tab);
  const second = canvas.openTab('main', raw);
  expect(second).not.toBe(tab);
  expect(captureReadAttachmentTarget(reference.documentId).ownerId).toBe(second);
  expect(first.ownerId).toBe(tab);
  expect(first.isOpen()).toBe(true);
  canvas.closeTab('main', tab);
  expect(first.isOpen()).toBe(false);
});
