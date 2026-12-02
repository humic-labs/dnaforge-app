import { userMessage } from '@waypoint/user-messages';
import { useCanvasStore } from '../canvas/public';
import { useToastStore } from '../../stores/toast-store';

export interface PendingChatAttachment {
  path: string;
  name: string;
}

const DEFAULT_HANDOFF_TIMEOUT_MS = 5_000;

let pendingAttachments: PendingChatAttachment[] = [];
let activeObserver: MutationObserver | null = null;
let activeTimeout: ReturnType<typeof setTimeout> | null = null;

export function importedFileBasename(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '');
  const segment = trimmed.split(/[\\/]/).pop();
  return segment && segment.length > 0 ? segment : filePath;
}

function stopHandoffWatcher(): void {
  if (activeObserver) {
    activeObserver.disconnect();
    activeObserver = null;
  }
  if (activeTimeout) {
    clearTimeout(activeTimeout);
    activeTimeout = null;
  }
}

export function drainPendingChatAttachments(): PendingChatAttachment[] {
  stopHandoffWatcher();
  const drained = pendingAttachments;
  pendingAttachments = [];
  return drained;
}

function deliverToZone(zone: Element): void {
  const queued = drainPendingChatAttachments();
  for (const attachment of queued) {
    zone.dispatchEvent(
      new CustomEvent('waypoint-file-drop', {
        bubbles: false,
        detail: { path: attachment.path, name: attachment.name },
      })
    );
  }
}

export function attachImportedFilesToChat(
  paths: string[],
  options: { timeoutMs?: number } = {}
): void {
  if (paths.length === 0) return;

  useCanvasStore.getState().openChatTab();

  const seen = new Set(pendingAttachments.map((item) => item.path));
  for (const path of paths) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    pendingAttachments.push({ path, name: importedFileBasename(path) });
  }

  const existingZone = document.querySelector('[data-chat-drop-zone]');
  if (existingZone) {
    deliverToZone(existingZone);
    return;
  }

  stopHandoffWatcher();

  const timeoutMs = options.timeoutMs ?? DEFAULT_HANDOFF_TIMEOUT_MS;
  const root = document.body ?? document.documentElement;
  if (typeof MutationObserver !== 'undefined' && root) {
    activeObserver = new MutationObserver(() => {
      const zone = document.querySelector('[data-chat-drop-zone]');
      if (zone) deliverToZone(zone);
    });
    activeObserver.observe(root, { childList: true, subtree: true });
  }

  activeTimeout = setTimeout(() => {
    const zone = document.querySelector('[data-chat-drop-zone]');
    if (zone) {
      deliverToZone(zone);
      return;
    }
    const dropped = drainPendingChatAttachments();
    if (dropped.length > 0) {
      useToastStore.getState().addToast(userMessage('import.chatAttachFailed'), {
        definition: 'import-chat-attach-failed',
        variant: 'error',
      });
    }
  }, timeoutMs);
}

export function resetChatAttachmentHandoffForTests(): void {
  stopHandoffWatcher();
  pendingAttachments = [];
}
