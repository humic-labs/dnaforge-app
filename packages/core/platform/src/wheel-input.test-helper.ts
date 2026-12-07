import {
  installNativeWheelMetadataSource,
  type NativeWheelInput,
  type NativeWheelMetadata,
} from './wheel-motion';

const fixtures = new WeakMap<
  Document,
  { emit: (packet: NativeWheelMetadata) => void; dispose: () => void; time: number }
>();

export function installNativeWheelSource(document: Document): () => void {
  let emit: (packet: NativeWheelMetadata) => void = () => undefined;
  const dispose = installNativeWheelMetadataSource(document, (callback) => {
    emit = callback;
    return () => undefined;
  });
  fixtures.set(document, { emit: (packet) => emit(packet), dispose, time: 0 });
  return () => {
    dispose();
    fixtures.delete(document);
  };
}

export function emitNativeWheelPacket(document: Document, packet: NativeWheelMetadata): void {
  fixtures.get(document)?.emit(packet);
}

type NativeWheelDispatch = NativeWheelInput & {
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

export function dispatchNativeWheel(document: Document, packet: NativeWheelDispatch): boolean {
  const target = document.elementFromPoint(packet.x, packet.y);
  return target ? dispatchNativeWheelTo(target, packet) : false;
}

export function dispatchNativeWheelTo(target: Element, packet: NativeWheelDispatch): boolean {
  const document = target.ownerDocument;
  const view = document.defaultView;
  if (!view) return false;
  const dispose = fixtures.has(document) ? undefined : installNativeWheelSource(document);
  const fixture = fixtures.get(document)!;
  fixture.time += 10;
  const event = new view.WheelEvent('wheel', {
    ...packet,
    clientX: packet.x,
    clientY: packet.y,
    deltaMode: 0,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, 'timeStamp', { value: fixture.time });
  const readWallClock = Date.now;
  const wallClock = readWallClock();
  Date.now = () => wallClock;
  try {
    fixture.emit({
      ...packet,
      timestamp: wallClock + 0.5 - (view.performance.now() - event.timeStamp),
    });
    target.dispatchEvent(event);
  } finally {
    Date.now = readWallClock;
  }
  dispose?.();
  return true;
}
