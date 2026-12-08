import { expect, it } from 'vitest';
import { groupHeader } from './sequence-group-header';

it('reserves the group header band without drawing on the map or intercepting its pointer', () => {
  const container = groupHeader.mount();
  try {
    expect(container.renderable).toBe(false);
    expect(container.eventMode).toBe('none');
  } finally {
    groupHeader.unmount(container);
  }
});
