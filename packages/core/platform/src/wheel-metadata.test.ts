// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  getNativeWheelInput,
  installNativeWheelMetadataSource,
  shouldAnimateWheel,
  whenWheelPrecisionKnown,
  type NativeWheelMetadata,
} from './wheel-motion';

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(performance, 'timeOrigin');
});

it('metadata decorates the original browser event without selecting or consuming its target', () => {
  let emit: (packet: NativeWheelMetadata) => void = () => undefined;
  const dispose = installNativeWheelMetadataSource(document, (listener) => {
    emit = listener;
    return () => undefined;
  });
  const target = document.createElement('div');
  document.body.append(target);
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 17 });
  emit({
    precise: false,
    phase: 0,
    momentumPhase: 0,
    ordinal: 1,
    timestamp: performance.timeOrigin + event.timeStamp,
  });
  let received: Event | null = null;
  target.addEventListener('wheel', (next) => {
    received = next;
  });
  target.dispatchEvent(event);
  expect(received).toBe(event);
  expect(event.defaultPrevented).toBe(false);
  expect(event.deltaY).toBe(17);
  expect(getNativeWheelInput(event)?.ordinal).toBe(1);
  expect(shouldAnimateWheel(event, document)).toBe(true);
  dispose();
  target.remove();
});

it('unknown, late and ambiguous packets cannot invent exact phase or event identity', () => {
  let emit: (packet: NativeWheelMetadata) => void = () => undefined;
  const dispose = installNativeWheelMetadataSource(document, (listener) => {
    emit = listener;
    return () => undefined;
  });
  const makeEvent = (time: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 4 });
    Object.defineProperty(event, 'timeStamp', { value: time });
    return event;
  };
  const unknown = makeEvent(100);
  document.dispatchEvent(unknown);
  expect(shouldAnimateWheel(unknown, document)).toBe(false);
  emit({
    precise: false,
    phase: 1,
    momentumPhase: 0,
    ordinal: 1,
    timestamp: performance.timeOrigin + 100,
  });
  expect(getNativeWheelInput(unknown)).toBeUndefined();
  for (const [ordinal, precise] of [
    [2, false],
    [3, true],
  ] as const)
    emit({ precise, phase: 1, momentumPhase: 0, ordinal, timestamp: performance.timeOrigin + 200 });
  const ambiguous = makeEvent(200);
  document.dispatchEvent(ambiguous);
  expect(getNativeWheelInput(ambiguous)).toBeUndefined();
  expect(shouldAnimateWheel(ambiguous, document)).toBe(false);
  expect(ambiguous.defaultPrevented).toBe(false);
  dispose();
});

it('pairs packets by wall clock after the renderer time origin drifts away from it', () => {
  let emit: (packet: NativeWheelMetadata) => void = () => undefined;
  const dispose = installNativeWheelMetadataSource(document, (listener) => {
    emit = listener;
    return () => undefined;
  });
  const wallClock = 1_800_000_000_000.75;
  const rendererNow = 5_000.25;
  vi.spyOn(Date, 'now').mockReturnValue(Math.floor(wallClock));
  vi.spyOn(performance, 'now').mockReturnValue(rendererNow);
  Object.defineProperty(performance, 'timeOrigin', {
    configurable: true,
    value: wallClock - rendererNow - 3,
  });
  const dispatch = (age: number, packet: Omit<NativeWheelMetadata, 'timestamp'>) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
    Object.defineProperty(event, 'timeStamp', { value: rendererNow - age });
    emit({ ...packet, timestamp: wallClock - age });
    document.body.dispatchEvent(event);
    return event;
  };

  const coarse = dispatch(24, { precise: false, phase: 0, momentumPhase: 0, ordinal: 1 });
  expect(getNativeWheelInput(coarse)).toEqual({
    precise: false,
    phase: 0,
    momentumPhase: 0,
    ordinal: 1,
  });
  expect(shouldAnimateWheel(coarse, document)).toBe(true);

  const precise = dispatch(16, { precise: true, phase: 1, momentumPhase: 0, ordinal: 2 });
  expect(getNativeWheelInput(precise)).toEqual({
    precise: true,
    phase: 1,
    momentumPhase: 0,
    ordinal: 2,
  });
  expect(shouldAnimateWheel(precise, document)).toBe(false);

  const unmatched = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
  Object.defineProperty(unmatched, 'timeStamp', { value: rendererNow - 4 });
  document.body.dispatchEvent(unmatched);
  expect(getNativeWheelInput(unmatched)).toBeUndefined();
  expect(shouldAnimateWheel(unmatched, document)).toBe(false);
  dispose();
});

it('a packet that reaches the renderer after its wheel event still classifies that event', async () => {
  let emit: (packet: NativeWheelMetadata) => void = () => undefined;
  const dispose = installNativeWheelMetadataSource(document, (listener) => {
    emit = listener;
    return () => undefined;
  });
  const wallClock = 1_800_000_000_000;
  const rendererNow = 5_000;
  vi.spyOn(Date, 'now').mockReturnValue(wallClock);
  vi.spyOn(performance, 'now').mockReturnValue(rendererNow);
  const dispatch = (age: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -40 });
    Object.defineProperty(event, 'timeStamp', { value: rendererNow - age });
    document.body.dispatchEvent(event);
    return event;
  };

  const late = dispatch(8);
  const known = vi.fn();
  expect(whenWheelPrecisionKnown(late, known)).toBe(true);
  expect(known).not.toHaveBeenCalled();
  emit({ precise: false, phase: 0, momentumPhase: 0, ordinal: 1, timestamp: wallClock - 8 });
  expect(known).toHaveBeenCalledTimes(1);
  expect(shouldAnimateWheel(late, document)).toBe(true);
  expect(getNativeWheelInput(late)).toBeUndefined();
  expect(whenWheelPrecisionKnown(late, known)).toBe(false);

  const withoutPacket = dispatch(4);
  await new Promise<void>((resolve) => {
    expect(whenWheelPrecisionKnown(withoutPacket, resolve)).toBe(true);
  });
  expect(shouldAnimateWheel(withoutPacket, document)).toBe(false);
  dispose();
});

it('matches pending wheel events across message tasks without extending their timestamp window', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const wallClock = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockReturnValue(wallClock);
  vi.spyOn(performance, 'now').mockReturnValue(100);
  let emit: (packet: NativeWheelMetadata) => void = () => undefined;
  const dispose = installNativeWheelMetadataSource(document, (listener) => {
    emit = listener;
    return () => undefined;
  });
  const dispatch = (time: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, deltaY: 40 });
    Object.defineProperty(event, 'timeStamp', { value: time });
    document.body.dispatchEvent(event);
    const settled = vi.fn(() => shouldAnimateWheel(event, document));
    expect(whenWheelPrecisionKnown(event, settled)).toBe(true);
    return settled;
  };
  try {
    const coarse = dispatch(80);
    const precise = dispatch(90);
    const unmatched = dispatch(100);
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
    vi.advanceTimersByTime(4);
    expect(coarse).not.toHaveBeenCalled();
    expect(precise).not.toHaveBeenCalled();
    emit({ precise: true, phase: 1, momentumPhase: 0, ordinal: 2, timestamp: wallClock - 10 });
    expect(precise).toHaveReturnedWith(false);
    expect(coarse).not.toHaveBeenCalled();
    vi.advanceTimersByTime(25);
    emit({
      precise: false,
      phase: 0,
      momentumPhase: 0,
      ordinal: 1,
      timestamp: wallClock - 20 + 1.35,
    });
    expect(coarse).toHaveReturnedWith(true);
    emit({ precise: false, phase: 0, momentumPhase: 0, ordinal: 3, timestamp: wallClock + 2 });
    expect(unmatched).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3);
    expect(unmatched).toHaveReturnedWith(false);
    expect(coarse).toHaveBeenCalledTimes(1);
    expect(precise).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
    vi.useRealTimers();
  }
});

it('recovers overdue device precision on demand without applying a zoom twice', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const wallClock = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockReturnValue(wallClock);
  vi.spyOn(performance, 'now').mockReturnValue(100);
  let finishLookup!: (precise: boolean | null) => void;
  const lookup = vi.fn(
    () =>
      new Promise<boolean | null>((resolve) => {
        finishLookup = resolve;
      })
  );
  let emit!: (packet: NativeWheelMetadata) => void;
  const dispose = installNativeWheelMetadataSource(
    document,
    (listener) => {
      emit = listener;
      return () => {};
    },
    lookup
  );
  try {
    for (const [index, precise] of [false, true, null].entries()) {
      const event = new WheelEvent('wheel', { bubbles: true, deltaY: 40 });
      const time = 80 + index * 10;
      Object.defineProperty(event, 'timeStamp', { value: time });
      document.body.dispatchEvent(event);
      expect(lookup).toHaveBeenCalledTimes(index);
      const settled = vi.fn(() => shouldAnimateWheel(event, document));
      const timestamp = wallClock + time - 100;
      expect(whenWheelPrecisionKnown(event, settled)).toBe(true);
      expect(lookup).toHaveBeenLastCalledWith(timestamp);
      vi.advanceTimersByTime(1400);
      expect(settled).not.toHaveBeenCalled();
      if (precise === true) emit({ precise, phase: 1, momentumPhase: 0, ordinal: 2, timestamp });
      finishLookup(precise);
      await Promise.resolve();
      expect(settled).toHaveBeenCalledTimes(1);
      expect(settled).toHaveReturnedWith(precise === false);
    }
  } finally {
    dispose();
    vi.useRealTimers();
  }
});
