// @electron-lane macos-gpu
import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';
import { webglElectronFixture, webglPageFixture } from './fixtures/webgl-electron';

const SOFTWARE_RENDERERS = /SwiftShader|llvmpipe|Microsoft Basic Render|Software Rasterizer/i;
const HARDWARE_VENDORS = /Apple|AMD|Intel|NVIDIA|Metal|Radeon|GeForce|M1|M2|M3|M4/i;

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  electronApp: webglElectronFixture('webgl-gpu-presence'),
  page: webglPageFixture,
});

test.describe('WebGL GPU lane — real-GPU presence', () => {
  test.skip(
    process.env.PLAYWRIGHT_GPU_AVAILABLE !== '1',
    'real-GPU lane only; run with PLAYWRIGHT_GPU_AVAILABLE=1 (macOS GPU lane)'
  );

  test('renderer is hardware-backed, not SwiftShader', async ({ page }) => {
    const info = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const gl = (canvas.getContext('webgl2') ||
        canvas.getContext('webgl')) as WebGLRenderingContext | null;
      if (!gl) return { ok: false as const, reason: 'no WebGL context' };
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) return { ok: false as const, reason: 'no WEBGL_debug_renderer_info' };
      return {
        ok: true as const,
        renderer: String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)),
        vendor: String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)),
      };
    });

    expect(info.ok, info.ok ? '' : `WebGL unavailable: ${info.reason}`).toBe(true);
    if (!info.ok) return;

    // eslint-disable-next-line no-console
    console.log(`[webgl-gpu-presence] renderer="${info.renderer}" vendor="${info.vendor}"`);

    expect(
      SOFTWARE_RENDERERS.test(info.renderer),
      `expected a hardware GPU but got a software rasterizer: "${info.renderer}"`
    ).toBe(false);
    expect(
      HARDWARE_VENDORS.test(info.renderer) || HARDWARE_VENDORS.test(info.vendor),
      `renderer not in the known hardware-vendor allowlist: "${info.renderer}" / "${info.vendor}"`
    ).toBe(true);
  });
});
