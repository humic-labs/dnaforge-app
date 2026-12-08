import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { documentLifecycle } from '../../../shared/document-lifecycle';
import {
  saveDocumentTargetId,
  type SaveDocumentTarget,
} from '../../../shared/save-document-events';

export function installControlledDocumentSaves() {
  const pending = new Map<string, (success: boolean) => void>();
  const key = (target: SaveDocumentTarget) => `${target.kind}:${saveDocumentTargetId(target)}`;
  beforeEach(() => {
    pending.clear();
    vi.spyOn(documentLifecycle, 'save').mockImplementation(
      (target) => new Promise<boolean>((resolve) => pending.set(key(target), resolve))
    );
    vi.spyOn(documentLifecycle, 'discard').mockResolvedValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  return async (target: SaveDocumentTarget & { success: boolean }) => {
    await act(async () => {
      const id = key(target);
      pending.get(id)?.(target.success);
      pending.delete(id);
    });
  };
}

export function chooseCloseAction(name: 'Save' | "Don't Save" | 'Cancel') {
  return fireEvent.click(screen.getByRole('button', { name }));
}

export function requestTabClosures(panelId: string, tabIds: string[]) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('artifact-document-close-request', { detail: { panelId, tabIds } })
    );
  });
}
