import { emitDesktopEvent } from '../../shared/desktop-event-bus';
import { create } from 'zustand';
import type { ImportDoorKind } from './components/LimsImportWizard';

interface LimsImportLaunchRequest {
  requestId: number;
  kind: ImportDoorKind | null;
  destinationPath: string | null;
}

interface LimsImportLaunchStore {
  request: LimsImportLaunchRequest | null;
  open: (request: Omit<LimsImportLaunchRequest, 'requestId'>) => void;
  consume: (requestId: number) => void;
}

let nextLaunchRequestId = 0;

export const useLimsImportLaunchStore = create<LimsImportLaunchStore>((set) => ({
  request: null,
  open: (request) => set({ request: { ...request, requestId: ++nextLaunchRequestId } }),
  consume: (requestId) =>
    set((state) => (state.request?.requestId === requestId ? { request: null } : state)),
}));

export function openLimsImportFromSharedPicker(
  kind: ImportDoorKind | null,
  destinationPath: string | null
): void {
  useLimsImportLaunchStore.getState().open({ kind, destinationPath });
  emitDesktopEvent("waypoint:open-lims-registry");
}
