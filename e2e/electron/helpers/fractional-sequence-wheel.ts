import { expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import { createNativeWheelInput } from '../fixtures/native-wheel-input';

type Point = { x: number; y: number };
type Gesture = (point: Point, deltas: number[]) => Promise<void>;

export type WithFractionalWheel = <T>(
  scale: number,
  run: (gesture: Gesture) => Promise<T>
) => Promise<T>;

export async function createFractionalSequenceWheel(
  app: ElectronApplication,
  page: Page,
  info: TestInfo
): Promise<WithFractionalWheel> {
  const native = await createNativeWheelInput(app, info);
  return async (scale, run) => {
    const dimensions = () =>
      page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
    const viewport = await dimensions();
    const original = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return { minimum: window.getMinimumSize(), content: window.getContentSize() };
    });
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.dpr,
        scale,
        mobile: false,
        dontSetVisibleSize: true,
      });
      await native.prepare({ width: viewport.width * scale, height: viewport.height * scale });
      await expect.poll(dimensions).toEqual(viewport);
      const observation = await page.evaluateHandle(() => {
        const packets: Array<{
          delta: number;
          x: number;
          y: number;
          command: boolean;
          trusted: boolean;
        }> = [];
        const onWheel = (event: WheelEvent) => {
          if (event.deltaY !== 0) {
            packets.push({
              delta: event.deltaY,
              x: event.clientX,
              y: event.clientY,
              command: event.metaKey,
              trusted: event.isTrusted,
            });
          }
        };
        window.addEventListener('wheel', onWheel, { capture: true, passive: true });
        return { packets, stop: () => window.removeEventListener('wheel', onWheel, true) };
      });
      const expected: Array<{ delta: number; point: Point }> = [];
      try {
        const result = await run(async (point, deltas) => {
          const target = { x: point.x * scale, y: point.y * scale };
          expected.push(...deltas.map((delta) => ({ delta, point })));
          await page.mouse.move(target.x, target.y);
          await page.keyboard.down('ControlOrMeta');
          try {
            for (const [index, delta] of deltas.entries()) {
              const points = delta * scale;
              if (!Number.isInteger(points))
                throw Error('Fractional wheel input needs whole AppKit points');
              await native(target, { deltaY: points, phase: index === 0 ? 1 : 4, command: true });
              await page.evaluate(
                () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
              );
            }
            await native(target, { deltaY: 0, phase: 8, command: true });
          } finally {
            await page.keyboard.up('ControlOrMeta');
          }
        });
        const packets = await observation.evaluate((capture) => capture.packets);
        expect(packets).toHaveLength(expected.length);
        for (const [index, packet] of packets.entries()) {
          expect(packet.trusted && packet.command).toBe(true);
          const { delta, point } = expected[index];
          expect(packet.delta).toBeCloseTo(delta, 6);
          expect(Math.abs(packet.x - point.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(packet.y - point.y)).toBeLessThanOrEqual(1);
        }
        return result;
      } finally {
        await observation.evaluate((capture) => capture.stop());
        await observation.dispose();
      }
    } finally {
      try {
        await app.evaluate(({ BrowserWindow }, { minimum, content }) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.setMinimumSize(minimum[0], minimum[1]);
          window.setContentSize(content[0], content[1]);
        }, original);
        await session.send('Emulation.clearDeviceMetricsOverride');
        await expect.poll(dimensions).toEqual(viewport);
      } finally {
        await session.detach();
      }
    }
  };
}
