import { BrowserWindow, type WebContents } from 'electron';
import { sameNativeWheelInstant } from '@waypoint/platform/native-wheel-timestamp';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { sequenceWheelContract } from '../shared/ipc/sequence-wheel.contract';
import type { NativeWheelMetadata } from '../shared/sequence-wheel-ownership';
import { handleGroup, sendRendererIpc } from '../shared/ipc-contract';

interface NativeSequenceWheel {
  trackWindow(handle: Buffer): number;
  removeWindow(token: number): void;
  setMouseHandler(
    handler: (
      token: number,
      precise: boolean,
      phase: number,
      momentumPhase: number,
      ordinal: number,
      timestamp: number
    ) => void
  ): void;
}

let native: NativeSequenceWheel | null = null;
const windows = new Map<number, BrowserWindow>();
const windowInputs = new WeakMap<WebContents, NativeWheelMetadata[]>();

export function installSequenceWheelMetadata(window: BrowserWindow): void {
  if (process.platform !== 'darwin') return;
  if (!native) {
    native = createRequire(import.meta.url)(
      join(__dirname, 'binaries', `sequence-wheel-${process.arch}.node`)
    ) as NativeSequenceWheel;
    handleGroup(sequenceWheelContract, {
      lookupPrecision: ({ sender }, wallClock) => {
        const packets = windowInputs
          .get(sender)
          ?.filter((packet) => sameNativeWheelInstant(packet.timestamp, wallClock));
        const first = packets?.[0];
        return first && packets?.every((packet) => packet.precise === first.precise)
          ? first.precise
          : null;
      },
    });
    native.setMouseHandler((token, precise, phase, momentumPhase, ordinal, timestamp) => {
      const target = windows.get(token);
      if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return;
      const packet = { precise, phase, momentumPhase, ordinal, timestamp };
      const recent = windowInputs.get(target.webContents)!;
      recent.push(packet);
      if (recent.length > 512) recent.shift();
      sendRendererIpc(target.webContents, 'sequenceWheel:metadata', packet);
    });
  }
  const token = native.trackWindow(window.getNativeWindowHandle());
  windowInputs.set(window.webContents, []);
  windows.set(token, window);
  window.once('closed', () => {
    windows.delete(token);
    native?.removeWindow(token);
  });
}
