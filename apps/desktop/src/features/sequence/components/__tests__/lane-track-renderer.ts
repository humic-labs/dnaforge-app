import { vi } from 'vitest';

export function createLaneTrackState() {
  let revision = 0;
  const trackColors = new Map<string, string | undefined>();
  const trackDataIds = new Set<string>();
  const tracks = {
    setTrackInstances: vi.fn((tracks: ReadonlyArray<{ id: string; color?: string }>) => {
      trackColors.clear();
      for (const track of tracks) trackColors.set(track.id, track.color);
      revision += 1;
    }),
    setTrackData: vi.fn((trackId: string) => {
      trackDataIds.add(trackId);
      revision += 1;
    }),
    getLaneContractRevision: vi.fn(() => revision),
    hasTrackInstance: vi.fn((trackId: string) => trackColors.has(trackId)),
    hasTrackData: vi.fn((trackId: string) => trackDataIds.has(trackId)),
  };
  return {
    tracks,
    setTrackColor: vi.fn((trackId: string, color: string | undefined) => {
      if (!trackColors.has(trackId) || trackColors.get(trackId) === color) return false;
      trackColors.set(trackId, color);
      revision += 1;
      return true;
    }),
    seedTrackData(trackId: string) {
      trackDataIds.add(trackId);
      revision += 1;
    },
    removeTrackInstance(trackId: string) {
      trackColors.delete(trackId);
      revision += 1;
    },
  };
}
