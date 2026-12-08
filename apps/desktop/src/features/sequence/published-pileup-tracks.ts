import type { PileupTrackData } from '@waypoint/genome-data';

type PublishedTrack = {
  current?: PileupTrackData;
  presented?: PileupTrackData;
};

export class PublishedPileupTracks {
  private readonly tracks = new Map<string, PublishedTrack>();

  get(trackId: string): PileupTrackData | undefined {
    return this.tracks.get(trackId)?.current;
  }

  readonly lastPresented = (trackId: string) => this.tracks.get(trackId)?.presented;

  present(
    renderer: { setTrackData(trackId: string, data: PileupTrackData): void },
    trackId: string,
    data: PileupTrackData
  ): void {
    const track: PublishedTrack = this.tracks.get(trackId) ?? {};
    this.tracks.set(trackId, track);
    track.current = data;
    renderer.setTrackData(trackId, data);
    track.presented = data;
  }

  retire(trackId: string): void {
    const track = this.tracks.get(trackId);
    if (track) track.current = undefined;
  }
}
