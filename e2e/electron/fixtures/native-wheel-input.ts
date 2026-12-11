import type { ElectronApplication, TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';
import { ELECTRON_MAIN } from './webgl-electron';

export async function readNativeWheelDiagnostics(app: ElectronApplication) {
  const nativePath = resolve(
    dirname(ELECTRON_MAIN),
    'binaries',
    `sequence-wheel-${process.arch}.node`
  );
  return app.evaluate((_electron, nativePath) => {
    const requireNative = process.getBuiltinModule('module').createRequire(process.execPath);
    return requireNative(nativePath).diagnostics();
  }, nativePath);
}

export interface NativeWheelPacket {
  deltaX?: number;
  deltaY: number;

  precise?: boolean;

  phase: number;

  momentum?: number;
  command?: boolean;
  control?: boolean;
  shift?: boolean;
}

export async function createNativeWheelInput(app: ElectronApplication, info: TestInfo) {
  if (process.platform !== 'darwin') throw Error('AppKit wheel input requires macOS');
  const modulePath = info.outputPath('native-wheel-input.node');
  await promisify(execFile)(process.execPath, [
    resolve(__dirname, '../../../apps/desktop/scripts/build-sequence-wheel.cjs'),
    '--test-output',
    modulePath,
  ]);
  const dispatch = async (point: { x: number; y: number }, packet: NativeWheelPacket) => {
    await app.evaluate(
      ({ BrowserWindow }, { modulePath, point, packet }) => {
        const requireNative = process.getBuiltinModule('module').createRequire(process.execPath);
        const native = requireNative(modulePath);
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw Error('Missing native sequence window');
        if (!window.isVisible()) window.showInactive();
        return native.dispatch(
          window.getNativeWindowHandle(),
          point.x,
          point.y,
          packet.deltaX ?? 0,
          packet.deltaY,
          packet.phase,
          packet.momentum ?? 0,
          (packet.command ? 1 << 20 : 0) |
            (packet.control ? 1 << 18 : 0) |
            (packet.shift ? 1 << 17 : 0),
          packet.precise === false ? 0 : 1
        );
      },
      { modulePath, point, packet }
    );
  };
  const burst = async (
    point: { x: number; y: number },
    packets: NativeWheelPacket[],
    intervalMs = 4,
    paced = false
  ) =>
    app.evaluate(
      async ({ BrowserWindow }, { modulePath, point, packets, intervalMs, paced }) => {
        const requireNative = process.getBuiltinModule('module').createRequire(process.execPath);
        const native = requireNative(modulePath);
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw Error('Missing native sequence window');
        if (!window.isVisible()) window.showInactive();
        const handle = window.getNativeWindowHandle();
        const times: number[] = [];
        const start = Number(process.hrtime.bigint()) / 1e6;
        for (const packet of packets) {
          times.push(Number(process.hrtime.bigint()) / 1e6);
          const delivery = native.dispatch(
            handle,
            point.x,
            point.y,
            packet.deltaX ?? 0,
            packet.deltaY,
            packet.phase,
            packet.momentum ?? 0,
            (packet.command ? 1 << 20 : 0) |
              (packet.control ? 1 << 18 : 0) |
              (packet.shift ? 1 << 17 : 0),
            packet.precise === false ? 0 : 1
          );
          if (delivery) await delivery;

          const deadline = paced
            ? times[times.length - 1] + intervalMs
            : start + times.length * intervalMs;
          const delay = Math.max(0, deadline - Number(process.hrtime.bigint()) / 1e6);
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
        return times;
      },
      { modulePath, point, packets, intervalMs, paced }
    );
  const pacedBurst = (
    point: { x: number; y: number },
    packets: NativeWheelPacket[],
    intervalMs = 4
  ) => burst(point, packets, intervalMs, true);
  const prepare = (viewport?: { width: number; height: number }) =>
    app.evaluate(({ BrowserWindow }, viewport) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw Error('Missing native sequence window');
      if (!window.isVisible()) window.showInactive();
      if (viewport) {
        const outer = window.getBounds();
        const content = window.getContentBounds();

        window.setMinimumSize(
          viewport.width + outer.width - content.width,
          viewport.height + outer.height - content.height
        );
        window.setContentSize(viewport.width, viewport.height);
      }
    }, viewport);
  return Object.assign(dispatch, { burst, pacedBurst, prepare });
}
