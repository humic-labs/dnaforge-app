export class WheelMotion {
  constructor(private readonly snapDistance = 1) {}
  private target: number | null = null;
  private position = 0;
  private owned = 0;
  private frameAt = 0;
  private inputAt = 0;

  get pending(): boolean {
    return this.target !== null;
  }
  get direction(): 1 | -1 {
    return (this.target ?? this.position) >= this.position ? 1 : -1;
  }
  cancel(): void {
    this.target = null;
  }
  commit(actual: number): void {
    this.owned = actual;
  }

  private rebase(actual: number, clamp: (value: number) => number): void {
    const shift = actual - this.owned;
    if (this.target !== null) this.target = clamp(this.target + shift);
    this.position = clamp(this.position + shift);
    this.owned = actual;
  }

  add(delta: number, actual: number, now: number, clamp: (value: number) => number): void {
    if (!Number.isFinite(delta) || !delta) return;
    if (this.target !== null && Math.sign(delta) !== Math.sign(this.target - this.position))
      this.cancel();
    if (this.target === null) {
      this.position = actual;
      this.owned = actual;
      this.frameAt = now;
    } else this.rebase(actual, clamp);
    const destination = clamp((this.target ?? this.position) + delta);
    this.inputAt = now;
    this.target = destination === this.position ? null : destination;
  }

  advance(actual: number, now: number, clamp: (value: number) => number): number | null {
    if (this.target === null) return null;
    this.rebase(actual, clamp);
    const distance = this.target - this.position;
    const elapsed = Math.max(8, Math.min(50, now - this.frameAt));
    this.frameAt = now;
    this.position =
      Math.abs(distance) <= this.snapDistance || now - this.inputAt >= 180
        ? this.target
        : this.position + distance * (1 - Math.exp(-elapsed / 42));
    if (Math.abs(this.target - this.position) <= Math.min(0.01, this.snapDistance / 100))
      this.target = null;
    return this.position;
  }
}

const NATIVE_WHEEL_METADATA_WAIT_MS = 32;
const nativeDocuments = new WeakSet<Document>();
const nativeInputs = new WeakMap<Event, Readonly<NativeWheelInput>>();
const nativePrecision = new WeakMap<Event, boolean>();
interface PendingWheelPrecision {
  listeners: Array<() => void>;
  lookup?: () => void;
}
const unresolvedPrecision = new WeakMap<Event, PendingWheelPrecision>();
const zoomTargets = new WeakMap<HTMLElement, (event: WheelEvent) => void>();

function settlePrecision(event: Event): void {
  const waiters = unresolvedPrecision.get(event);
  if (!waiters) return;
  unresolvedPrecision.delete(event);
  for (const waiter of waiters.listeners) waiter();
}

export function whenWheelPrecisionKnown(event: WheelEvent, onKnown: () => void): boolean {
  const waiters = unresolvedPrecision.get(event);
  if (!waiters) return false;
  waiters.listeners.push(onKnown);
  const lookup = waiters.lookup;
  if (lookup) {
    waiters.lookup = undefined;
    lookup();
  }
  return true;
}

export function registerWheelZoomTarget(
  target: HTMLElement,
  onWheel: (event: WheelEvent) => void
): () => void {
  zoomTargets.set(target, onWheel);
  target.setAttribute('data-sequence-wheel-zoom-target', '');
  return () => {
    if (zoomTargets.get(target) !== onWheel) return;
    zoomTargets.delete(target);
    target.removeAttribute('data-sequence-wheel-zoom-target');
  };
}

export function forwardWheelZoom(event: WheelEvent, target: HTMLElement): boolean {
  const onWheel = zoomTargets.get(target);
  const view = target.ownerDocument.defaultView;
  if (!onWheel || !view || event.defaultPrevented) return false;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const input = new view.WheelEvent('wheel', {
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaZ: event.deltaZ,
    deltaMode: event.deltaMode,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    ctrlKey: event.ctrlKey || !event.metaKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    cancelable: true,
  });
  const precision = nativePrecision.get(event);
  if (precision !== undefined) nativePrecision.set(input, precision);
  if (unresolvedPrecision.has(event)) {
    unresolvedPrecision.set(input, { listeners: [] });
    whenWheelPrecisionKnown(event, () => {
      const known = nativePrecision.get(event);
      if (known !== undefined) nativePrecision.set(input, known);
      settlePrecision(input);
    });
  }
  const native = nativeInputs.get(event);
  if (native) {
    nativeInputs.set(input, native);
    Object.defineProperty(input, 'nativeSequenceWheel', { value: native });
  }
  event.preventDefault();
  event.stopPropagation();
  onWheel(input);
  return true;
}

export interface NativeWheelInput {
  precise: boolean;
  phase: number;
  momentumPhase: number;
  ordinal: number;
}

function installNativeWheelSource(document: Document): () => void {
  nativeDocuments.add(document);
  return () => nativeDocuments.delete(document);
}

export function shouldAnimateWheel(event: WheelEvent, document: Document): boolean {
  const precise = nativeInputs.get(event)?.precise ?? nativePrecision.get(event);
  return precise !== undefined ? !precise : event.deltaMode !== 0 || !nativeDocuments.has(document);
}

export function getNativeWheelInput(event: Event): Readonly<NativeWheelInput> | undefined {
  return nativeInputs.get(event);
}

export interface NativeWheelMetadata extends NativeWheelInput {
  timestamp: number;
}

export function supportsWheelMomentum(): boolean {
  return typeof WheelEvent !== 'undefined' && 'momentum' in WheelEvent.prototype;
}

function wallClockAtEvent(event: Event, clock: Performance): number {
  return Date.now() - (clock.now() - event.timeStamp);
}

export function sameNativeInstant(packet: NativeWheelMetadata, wallClock: number): boolean {
  const packetLead = packet.timestamp - wallClock;
  return packetLead >= -0.5 && packetLead <= 1.5;
}

export function installNativeWheelMetadataSource(
  document: Document,
  subscribe: (listener: (packet: NativeWheelMetadata) => void) => () => void,
  lookupPrecision?: (wallClock: number) => Promise<boolean | null>
): () => void {
  const packets: NativeWheelMetadata[] = [];
  const unresolved: Array<{
    event: WheelEvent;
    wallClock: number;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  const settle = (entry: (typeof unresolved)[number]) => {
    const index = unresolved.indexOf(entry);
    if (index < 0) return;
    unresolved.splice(index, 1);
    clearTimeout(entry.timer);
    settlePrecision(entry.event);
  };
  const disposeSource = installNativeWheelSource(document);
  const unsubscribe = subscribe((packet) => {
    packets.push(packet);
    if (packets.length > 512) packets.splice(0, packets.length - 512);
    for (const entry of unresolved.filter(({ wallClock }) =>
      sameNativeInstant(packet, wallClock)
    )) {
      nativePrecision.set(entry.event, packet.precise);
      settle(entry);
    }
  });
  const onWheel = (event: WheelEvent) => {
    const clock = document.defaultView?.performance;
    if (!clock) return;
    const wallClock = wallClockAtEvent(event, clock);
    const candidates = packets.filter((packet) => sameNativeInstant(packet, wallClock));
    const packet = candidates.at(-1);
    if (packet && candidates.every((candidate) => candidate.precise === packet.precise)) {
      nativePrecision.set(event, packet.precise);
      if (candidates.length === 1) {
        const input = {
          precise: packet.precise,
          phase: packet.phase,
          momentumPhase: packet.momentumPhase,
          ordinal: packet.ordinal,
        };
        nativeInputs.set(event, input);
        Object.defineProperty(event, 'nativeSequenceWheel', { value: input });
      }
    } else if (!packet && event.deltaMode === 0) {
      const entry = {
        event,
        wallClock,
        timer: setTimeout(() => settle(entry), NATIVE_WHEEL_METADATA_WAIT_MS),
      };
      unresolved.push(entry);
      const pending: PendingWheelPrecision = { listeners: [] };
      if (lookupPrecision) {
        pending.lookup = () => {
          clearTimeout(entry.timer);
          void lookupPrecision(wallClock).then(
            (precise) => {
              if (unresolvedPrecision.get(event) !== pending) return;
              if (precise !== null) nativePrecision.set(event, precise);
              settle(entry);
            },
            () => settle(entry)
          );
        };
      }
      unresolvedPrecision.set(event, pending);
    }
  };
  document.addEventListener('wheel', onWheel, { capture: true, passive: true });
  return () => {
    unsubscribe();
    disposeSource();
    document.removeEventListener('wheel', onWheel, { capture: true });
    for (const entry of [...unresolved]) settle(entry);
  };
}
