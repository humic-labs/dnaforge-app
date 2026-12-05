import { Graphics } from 'pixi.js';
import type { PixiLinearTrackRenderer } from '@waypoint/genome-renderer';

export const groupHeader: PixiLinearTrackRenderer = {
  type: 'track-group-header',
  mount: () => new Graphics(),
  paint({ container, layoutEntry, viewportWidthPx, theme }) {
    const graphics = container as Graphics;
    graphics.clear();
    graphics
      .rect(0, 0, viewportWidthPx, layoutEntry.height)
      .fill({ color: theme.mode === 'dark' ? 0xffffff : 0x17212b, alpha: 0.045 });
  },
  unmount: (container) => container.destroy(),
};
