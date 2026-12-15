export function gpuSlug(renderer: string): string {
  return renderer
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function hardwareFingerprint(
  platform: string = process.platform,
  arch: string = process.arch,
  gpuRenderer: string = String(process.env.__TIER2_GPU_RENDERER__ || 'unknown')
): string {
  return `${platform}-${arch}-${gpuSlug(gpuRenderer) || 'unknown'}`;
}
