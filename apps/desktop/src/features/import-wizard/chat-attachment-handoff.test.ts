/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userMessage } from '@waypoint/user-messages';

const h = vi.hoisted(() => ({
  openChatTab: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../canvas/public', () => ({
  useCanvasStore: {
    getState: () => ({ openChatTab: h.openChatTab }),
  },
}));

vi.mock('../../stores/toast-store', () => ({
  useToastStore: {
    getState: () => ({ addToast: h.addToast }),
  },
}));

import {
  attachImportedFilesToChat,
  drainPendingChatAttachments,
  importedFileBasename,
  resetChatAttachmentHandoffForTests,
} from './chat-attachment-handoff';

describe('chat-attachment-handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    document.body.innerHTML = '';
    resetChatAttachmentHandoffForTests();
  });

  afterEach(() => {
    resetChatAttachmentHandoffForTests();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('extracts basenames for both POSIX and Windows paths', () => {
    expect(importedFileBasename('/Users/lab/plasmids/pUC19.gb')).toBe('pUC19.gb');
    expect(importedFileBasename('C:\\Users\\lab\\plasmids\\pUC19.gb')).toBe('pUC19.gb');
    expect(importedFileBasename('C:\\Users\\lab\\folder\\')).toBe('folder');
  });

  it('delivers immediately when the chat drop zone is already mounted', () => {
    const zone = document.createElement('div');
    zone.setAttribute('data-chat-drop-zone', '');
    document.body.appendChild(zone);
    const received: Array<{ path: string; name: string }> = [];
    zone.addEventListener('waypoint-file-drop', (event) => {
      received.push((event as CustomEvent<{ path: string; name: string }>).detail);
    });

    attachImportedFilesToChat(['C:\\data\\seq.fasta', '/tmp/notes.md']);

    expect(h.openChatTab).toHaveBeenCalledTimes(1);
    expect(received).toEqual([
      { path: 'C:\\data\\seq.fasta', name: 'seq.fasta' },
      { path: '/tmp/notes.md', name: 'notes.md' },
    ]);
    expect(drainPendingChatAttachments()).toEqual([]);
  });

  it('delivers via MutationObserver as soon as the chat drop zone mounts asynchronously', async () => {
    vi.useRealTimers();
    attachImportedFilesToChat(['C:\\data\\late.gb']);

    const zone = document.createElement('div');
    zone.setAttribute('data-chat-drop-zone', '');
    const received: Array<{ path: string; name: string }> = [];
    zone.addEventListener('waypoint-file-drop', (event) => {
      received.push((event as CustomEvent<{ path: string; name: string }>).detail);
    });
    document.body.appendChild(zone);

    await Promise.resolve();
    expect(received).toEqual([{ path: 'C:\\data\\late.gb', name: 'late.gb' }]);
    expect(h.addToast).not.toHaveBeenCalled();
  });

  it('notifies the user via toast instead of silently dropping files if chat never mounts', () => {
    attachImportedFilesToChat(['/workspace/orphan.gb'], { timeoutMs: 250 });

    vi.advanceTimersByTime(250);

    expect(h.addToast).toHaveBeenCalledWith(userMessage('import.chatAttachFailed'), {
      definition: 'import-chat-attach-failed',
      variant: 'error',
    });
    expect(drainPendingChatAttachments()).toEqual([]);
  });
});
