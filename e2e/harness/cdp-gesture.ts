import type { Page } from '@playwright/test';

export async function dragSelection(
  page: Page,
  opts: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    durationMs?: number;
    hz?: number;
  }
): Promise<void> {
  const client = await page.context().newCDPSession(page);
  const hz = opts.hz ?? 60;
  const durationMs = opts.durationMs ?? 500;
  const frameMs = 1000 / hz;
  const steps = Math.max(2, Math.round((durationMs / 1000) * hz));

  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: opts.startX,
    y: opts.startY,
    button: 'left',
    clickCount: 1,
    buttons: 1,
  });

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = opts.startX + (opts.endX - opts.startX) * t;
    const y = opts.startY + (opts.endY - opts.startY) * t;
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'left',
      buttons: 1,
    });
    await sleep(frameMs);
  }

  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: opts.endX,
    y: opts.endY,
    button: 'left',
    clickCount: 1,
    buttons: 0,
  });

  await client.detach();
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}
