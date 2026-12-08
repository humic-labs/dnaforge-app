import type { TrackStack } from '@waypoint/genome-data';

export type TrackGroupAppearance = 'classic' | 'headers' | 'bands' | 'neutral';

export interface TrackGroupPaint {
  readonly color: number;
  readonly alpha: number;
  readonly railAlpha: number;
}

const groupColors = {
  light: [0x337e80, 0x77629c, 0x986f36, 0x496d9d, 0x957087, 0x657e49],
  dark: [0x81c2c0, 0xb5a2d1, 0xd2b080, 0x96b6e0, 0xcf9fbc, 0xb4c998],
} as const;

export function trackGroupPaints(
  stack: TrackStack,
  appearance: TrackGroupAppearance,
  dark: boolean
): ReadonlyMap<string, TrackGroupPaint> {
  const paints = new Map<string, TrackGroupPaint>();
  if (appearance === 'classic') return paints;

  const palette = groupColors[dark ? 'dark' : 'light'];
  const groups = stack
    .filter((track) => track.kind === 'group')
    .sort((a, b) => a.id.localeCompare(b.id));
  const members = new Map<string, TrackGroupPaint>();
  const memberAlpha = { headers: 0, bands: 0.075, neutral: 0.035 }[appearance];
  const neutralColor = dark ? 0xced3db : 0x56606b;
  for (const [index, group] of groups.entries()) {
    const color = appearance === 'neutral' ? neutralColor : palette[index % palette.length]!;
    const header = { color, alpha: dark ? 0.24 : 0.21, railAlpha: 0.85 };
    paints.set(group.id, header);
    if (group.groupType === 'sample') paints.set(group.consensusTrackId, header);
    members.set(group.id, {
      color,
      alpha: memberAlpha,
      railAlpha: appearance === 'neutral' ? 0.18 : 0.55,
    });
  }
  for (const track of stack) {
    if (!track.groupId || paints.has(track.id)) continue;
    const paint = members.get(track.groupId);
    if (paint) paints.set(track.id, paint);
  }
  return paints;
}
