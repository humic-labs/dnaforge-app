import { _electron } from '@playwright/test';
import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { getGpuRendererFromElectronMain, getWebglRenderer, getGpuFeatureStatus } from './cdp';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const ELECTRON_MAIN = join(__dirname, '../../apps/desktop/out/main/index.js');

const SOFTWARE_RENDERERS = /SwiftShader|llvmpipe|Microsoft Basic Render|Software Rasterizer/i;
const HARDWARE_VENDORS = /Apple|AMD|Intel|NVIDIA|Metal|Radeon|GeForce|M1|M2|M3|M4/i;

export default async function globalSetup(): Promise<void> {
  execFileSync(
    process.execPath,
    [join(__dirname, '../../apps/desktop/scripts/ensure-dugite-git.cjs')],
    { cwd: join(__dirname, '../..'), stdio: 'inherit' }
  );
  if (!existsSync(ELECTRON_MAIN)) {
    throw new Error(
      `Electron build missing at ${ELECTRON_MAIN}.\n` +
        `Run: cd apps/desktop && npx electron-vite build`
    );
  }

  const app = await _electron.launch({
    args: [ELECTRON_MAIN, ...(process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      NODE_ENV: 'test',
    },
    timeout: 60_000,
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await waitForPaintFlush(page, 2);

    const [cdpRenderer, webglRenderer, featureStatus] = await Promise.all([
      getGpuRendererFromElectronMain(app),
      getWebglRenderer(page),
      getGpuFeatureStatus(app),
    ]);

    if (SOFTWARE_RENDERERS.test(cdpRenderer)) {
      throw new Error(
        `Tier 2 requires hardware GPU.\n` +
          `  CDP renderer: "${cdpRenderer}"\n` +
          `  WebGL renderer: "${webglRenderer}"\n` +
          `  GPU feature status: ${JSON.stringify(featureStatus, null, 2)}\n\n` +
          `Set SKIP_TIER2=1 to skip on machines without hardware GPU.`
      );
    }
    if (!HARDWARE_VENDORS.test(cdpRenderer) && !HARDWARE_VENDORS.test(webglRenderer)) {
      throw new Error(
        `Unrecognized GPU vendor — not in allowlist.\n` +
          `  CDP renderer: "${cdpRenderer}"\n` +
          `  WebGL renderer: "${webglRenderer}"\n` +
          `  Update SOFTWARE_RENDERERS/HARDWARE_VENDORS in globalSetup.ts if this is a new valid vendor.`
      );
    }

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
  } finally {
    await app.close();
  }
}
