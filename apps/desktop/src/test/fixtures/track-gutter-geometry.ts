import { createEvent, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';

export function firePointerAt(
  type: 'down' | 'move' | 'up',
  target: Element | Document,
  clientY: number,
  pointerId: number
): void {
  const event =
    type === 'down'
      ? createEvent.pointerDown(target)
      : type === 'move'
        ? createEvent.pointerMove(target)
        : createEvent.pointerUp(target);
  Object.defineProperties(event, {
    button: { value: 0 },
    clientX: { value: 10 },
    clientY: { value: clientY },
    pointerId: { value: pointerId },
  });
  fireEvent(target, event);
}

export function mockGutterBounds(element: Element, top: number, height: number): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom: top + height,
    left: 0,
    right: 220,
    width: 220,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
}
