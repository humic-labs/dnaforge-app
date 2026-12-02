import { create } from 'zustand';
import { useCanvasStore } from '../../canvas/public/store';
import type { ChromatogramLaneOptions } from './chromatogram-lane';

export interface AttachedRead {
  id: string;
  label: string;
  sourcePath?: string;
  laneOptions: ChromatogramLaneOptions;
  identity: number;
  coverageStart: number;
  coverageEnd: number;
}

interface AttachedReadsState {
  attachedBySequenceId: Record<string, AttachedRead[]>;
  restore: (sequenceId: string, reads: AttachedRead[]) => void;
  attach: (sequenceId: string, read: AttachedRead) => void;
  detach: (sequenceId: string, readId: string) => void;
  clear: (sequenceId?: string) => void;
}

const listeners = new Map<string, () => void>();
export function subscribeToReadAttachments(tabId: string, listener: () => void) {
  listeners.set(tabId, listener);
  const isOpen = () =>
    Object.values(useCanvasStore.getState().panels).some((panel) =>
      panel.tabs.some((tab) => tab.id === tabId)
    );
  const release = () => {
    if (isOpen()) return;
    unsubscribe();
    if (listeners.get(tabId) === listener) {
      listeners.delete(tabId);
      useAttachedReadsStore.getState().clear(tabId);
    }
  };
  const unsubscribe = useCanvasStore.subscribe((state, previous) => {
    if (listeners.get(tabId) !== listener) unsubscribe();
    else if (state.panels !== previous.panels) release();
  });
  return release;
}

export const useAttachedReadsStore = create<AttachedReadsState>((set) => ({
  attachedBySequenceId: {},
  restore: (sequenceId, reads) =>
    set((state) => ({
      attachedBySequenceId: { ...state.attachedBySequenceId, [sequenceId]: reads },
    })),
  attach: (sequenceId, read) => {
    set((state) => {
      const existing = state.attachedBySequenceId[sequenceId] ?? [];
      const filtered = existing.filter((r) => r.id !== read.id);
      return {
        attachedBySequenceId: {
          ...state.attachedBySequenceId,
          [sequenceId]: [...filtered, read],
        },
      };
    });
    listeners.get(sequenceId)?.();
  },
  detach: (sequenceId, readId) => {
    let removed = false;
    set((state) => {
      const existing = state.attachedBySequenceId[sequenceId];
      if (!existing) return state;
      const filtered = existing.filter((r) => r.id !== readId);
      if (filtered.length === existing.length) return state;
      removed = true;
      return {
        attachedBySequenceId: {
          ...state.attachedBySequenceId,
          [sequenceId]: filtered,
        },
      };
    });
    if (removed) listeners.get(sequenceId)?.();
  },
  clear: (sequenceId) =>
    set((state) => {
      if (!sequenceId) return { attachedBySequenceId: {} };
      if (!(sequenceId in state.attachedBySequenceId)) return state;
      const { [sequenceId]: _removed, ...rest } = state.attachedBySequenceId;
      return { attachedBySequenceId: rest };
    }),
}));
