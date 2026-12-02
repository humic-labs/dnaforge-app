import { create } from 'zustand';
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

type AttachmentListener = (sequenceId: string) => void;
const listeners = new Set<AttachmentListener>();
export function subscribeToReadAttachments(listener: AttachmentListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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
    for (const listener of listeners) listener(sequenceId);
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
    if (removed) for (const listener of listeners) listener(sequenceId);
  },
  clear: (sequenceId) =>
    set((state) => {
      if (!sequenceId) return { attachedBySequenceId: {} };
      if (!(sequenceId in state.attachedBySequenceId)) return state;
      const { [sequenceId]: _removed, ...rest } = state.attachedBySequenceId;
      return { attachedBySequenceId: rest };
    }),
}));
