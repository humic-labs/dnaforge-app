import { Container } from 'pixi.js';
import type { PixiLinearTrackRenderer } from '@waypoint/genome-renderer';

export const groupHeader = {
  type: 'track-group-header',
  mount: () => new Container({ renderable: false, eventMode: 'none' }),
  paint() {},
  unmount: (container) => container.destroy(),
} satisfies PixiLinearTrackRenderer;
