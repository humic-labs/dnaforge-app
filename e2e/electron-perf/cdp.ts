import type { CDPSession, Page, ElectronApplication } from '@playwright/test';

export interface ChromeTraceEvent {
  name: string;
  cat: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: Record<string, unknown>;
  id2?: { local?: string; global?: string };
}

const DEFAULT_CATEGORIES = 'devtools.timeline,gpu,v8,disabled-by-default-devtools.timeline.frame';

export class PerfTrace {
  private cdp: CDPSession | null = null;
  private buffered: ChromeTraceEvent[] = [];
  private completion: Promise<void> | null = null;

  constructor(private page: Page) {}

  async start(categories: string = DEFAULT_CATEGORIES): Promise<void> {
    if (this.cdp) throw new Error('Trace already started');
    this.buffered = [];
    this.cdp = await this.page.context().newCDPSession(this.page);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.cdp.on('Tracing.dataCollected', (evt: any) => {
      const value = evt?.value;
      if (Array.isArray(value)) this.buffered.push(...value);
    });

    const cdp = this.cdp;
    this.completion = new Promise<void>((resolve) => {
      cdp.once('Tracing.tracingComplete', () => resolve());
    });

    await this.cdp.send('Tracing.start', {
      categories,
      transferMode: 'ReportEvents',
      options: 'sampling-frequency=10000',
    });
  }

  async stop(): Promise<ChromeTraceEvent[]> {
    if (!this.cdp || !this.completion) throw new Error('Trace not started');
    await this.cdp.send('Tracing.end');
    await this.completion;
    const out = this.buffered.slice();
    this.cdp = null;
    this.completion = null;
    return out;
  }
}

export async function getGpuRendererFromElectronMain(app: ElectronApplication): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const info: any = await app.evaluate(async ({ app: electronApp }) => {
    try {
      return await electronApp.getGPUInfo('complete');
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
  if (!info || info.error) return `UNKNOWN (${info?.error ?? 'no info'})`;

  const devs = Array.isArray(info.gpuDevice) ? info.gpuDevice : [];
  const device = devs[0];
  const parts: string[] = [];
  if (device && typeof device.vendorString === 'string') parts.push(device.vendorString);
  if (device && typeof device.deviceString === 'string') parts.push(device.deviceString);
  if (parts.length === 0 && info.auxAttributes) {
    const aux = info.auxAttributes;
    if (typeof aux.glVendor === 'string') parts.push(aux.glVendor);
    if (typeof aux.glRenderer === 'string') parts.push(aux.glRenderer);
  }
  return parts.join(' ').trim() || 'UNKNOWN';
}

export async function getGpuFeatureStatus(
  app: ElectronApplication
): Promise<Record<string, string>> {
  return app.evaluate(async ({ app: electronApp }) => {
    try {
      return electronApp.getGPUFeatureStatus();
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
}

export async function getWebglRenderer(page: Page): Promise<string> {
  return page.evaluate(() => {
    try {
      const c = document.createElement('canvas');
      const gl =
        (c.getContext('webgl2') as WebGL2RenderingContext | null) ||
        (c.getContext('webgl') as WebGLRenderingContext | null);
      if (!gl) return 'NO-WEBGL';
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) return 'NO-DEBUG-RENDERER-EXT';
      return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    } catch (err) {
      return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
    }
  });
}
