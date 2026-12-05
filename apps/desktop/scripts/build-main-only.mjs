import { resolveConfig } from 'electron-vite';
import { build } from 'vite';

process.env.NODE_ENV_ELECTRON_VITE = 'production';

const resolved = await resolveConfig({}, 'build', 'production');
const mainConfig = resolved.config?.main;
if (!mainConfig) {
  throw new Error('Missing main build configuration in electron.vite.config');
}
if (mainConfig.build?.watch) {
  mainConfig.build.watch = null;
}

await build(mainConfig);
