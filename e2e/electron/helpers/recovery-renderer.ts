import type { ElectronApplication } from '@playwright/test';

export function runInRecoveryRenderer<T>(app: ElectronApplication, source: string): Promise<T> {
  return app.evaluate(
    ({ BrowserWindow }, script) =>
      Promise.race([
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(script),
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Renderer did not answer')), 5000)
        ),
      ]),
    source
  ) as Promise<T>;
}

export async function clickRecoveryButton(app: ElectronApplication, label: string): Promise<void> {
  const rect = await runInRecoveryRenderer<{ x: number; y: number } | null>(
    app,
    `(() => {
      const b = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`
  );
  if (!rect) throw new Error(`Button not found: ${label}`);
  await app.evaluate(({ BrowserWindow }, point) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const zoom = contents.getZoomFactor();
    const x = Math.round(point.x * zoom);
    const y = Math.round(point.y * zoom);
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }, rect);
}
