export const REAL_GPU_ONLY_SKIP_REASON =
  'Real-GPU lane only: this spec can distinguish hardware rendering from a software rasterizer. Runs where PLAYWRIGHT_GPU_AVAILABLE=1 (the macOS MolStar GPU lane) and locally via scripts/e2e-electron.sh.';

export function shouldSkipWithoutRealGpu(): boolean {
  return process.env.PLAYWRIGHT_GPU_AVAILABLE !== '1';
}

export const MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON =
  'Live Mol* WebGL is enforced by the Electron MolStar live macOS job; Linux xvfb does not provide a reliable Mol* WebGL context.';

export function shouldSkipMolstarLiveWebglOnThisRunner(): boolean {
  return process.env.CI === 'true' && process.platform === 'linux';
}
