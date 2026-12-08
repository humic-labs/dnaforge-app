import { create } from 'zustand';
import {
  applyTrackInstanceCommand,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';

interface PendingTracks {
  context: string;
  commands: TrackInstanceCommand[];
}
interface DraftState {
  byTab: ReadonlyMap<string, PendingTracks>;
}
export const useUnsavedSequenceTracks = create<DraftState>(() => ({ byTab: new Map() }));
export function applyUnsavedSequenceTrackCommands(
  stack: TrackStack,
  tabId: string | undefined,
  context: string,
  byTab = useUnsavedSequenceTracks.getState().byTab
) {
  const entry = tabId ? byTab.get(tabId) : undefined;
  if (entry?.context !== context) return stack;
  return entry.commands.reduce(
    (result, command) =>
      (
        command.type === 'create-group'
          ? command.trackIds.every((id) => result.some((track) => track.id === id))
          : result.some((track) => track.id === command.id)
      )
        ? applyTrackInstanceCommand(result, command)
        : result,
    stack
  );
}
export function editUnsavedSequenceTrack(
  tabId: string,
  context: string,
  stack: TrackStack,
  command: TrackInstanceCommand
) {
  applyTrackInstanceCommand(stack, command);
  useUnsavedSequenceTracks.setState(({ byTab }) => {
    const entry = byTab.get(tabId);
    return {
      byTab: new Map(byTab).set(tabId, {
        context,
        commands: [...(entry?.context === context ? entry.commands : []), command],
      }),
    };
  });
}
