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
  return rendererLabel(info.gpuDevice?.[0], info.auxAttributes);
}

function rendererLabel(
  device?: { vendorString?: string; deviceString?: string },
  auxAttributes?: Record<string, unknown>
): string {
  const deviceParts = [device?.vendorString, device?.deviceString].filter(
    (part) => typeof part === 'string'
  );
  const parts = deviceParts.length
    ? deviceParts
    : [auxAttributes?.glVendor, auxAttributes?.glRenderer];
  return (
    parts
      .filter((part) => typeof part === 'string')
      .join(' ')
      .trim() || 'UNKNOWN'
  );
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

const SOFTWARE_RENDERERS = /SwiftShader|llvmpipe|Microsoft Basic Render|Software Rasterizer/i;
const HARDWARE_VENDORS = /Apple|AMD|Intel|NVIDIA|Metal|Radeon|GeForce|M1|M2|M3|M4/i;

export async function checkMeasuredGpu(app: ElectronApplication, page: Page) {
  const browser = page.context().browser();
  const webglRenderer = await getWebglRenderer(page);
  let cdpRenderer: string;
  let featureStatus: Record<string, unknown>;
  if (browser) {
    const session = await browser.newBrowserCDPSession();
    try {
      const { gpu } = await session.send('SystemInfo.getInfo');
      cdpRenderer = rendererLabel(gpu.devices[0], gpu.auxAttributes);
      featureStatus = gpu.featureStatus ?? {};
    } finally {
      await session.detach();
    }
  } else {
    [cdpRenderer, featureStatus] = await Promise.all([
      getGpuRendererFromElectronMain(app),
      getGpuFeatureStatus(app),
    ]);
  }
  const identity = `CDP renderer: "${cdpRenderer}"\n  WebGL renderer: "${webglRenderer}"`;
  if (SOFTWARE_RENDERERS.test(cdpRenderer))
    throw new Error(
      `Tier 2 requires hardware GPU.\n  ${identity}\n  GPU feature status: ${JSON.stringify(featureStatus)}\nSet SKIP_TIER2=1 to skip on machines without hardware GPU.`
    );
  if (!HARDWARE_VENDORS.test(cdpRenderer) && !HARDWARE_VENDORS.test(webglRenderer))
    throw new Error(`Unrecognized GPU vendor — not in allowlist.\n  ${identity}`);
  const softwareFeature = Object.entries(featureStatus).find(([, v]) =>
    /software|disabled_software/i.test(String(v))
  );
  if (softwareFeature) {
    // eslint-disable-next-line no-console
    console.warn(
      `[tier2] GPU feature "${softwareFeature[0]}" is running in software mode: "${softwareFeature[1]}". ` +
        `Perf numbers may be pessimistic.`
    );
  }

  process.env.__TIER2_GPU_RENDERER__ = cdpRenderer;
  // eslint-disable-next-line no-console
  console.log(`[tier2] Hardware GPU verified: ${cdpRenderer}`);
  return { cdpRenderer, webglRenderer };
}
