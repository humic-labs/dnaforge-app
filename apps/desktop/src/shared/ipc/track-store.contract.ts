import type { TrackFileText, TrackListing, TrackMeta, TrackRef } from '../track-store';
import { defineGroup, invoke } from './contract';

export const trackStoreContract = defineGroup('trackStore', {
  root: invoke<[], string>(),
  listAssemblies: invoke<[], readonly string[]>(),
  listTracks: invoke<[accession: string], readonly TrackListing[]>(),
  readMeta: invoke<[ref: TrackRef], TrackMeta>(),
  readTrackFile: invoke<[ref: TrackRef], TrackFileText>(),
  refresh: invoke<[], { seeded: number }>(),
});
