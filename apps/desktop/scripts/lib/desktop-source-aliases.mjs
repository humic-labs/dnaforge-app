import { resolve } from 'node:path';
import defaultManifest from '../../source-aliases.json' with { type: 'json' };

export function desktopSourceAliases(directory, target, manifest = defaultManifest) {
  const excluded = new Set(manifest.exclude[target]);
  return Object.fromEntries(
    Object.entries(manifest.paths)
      .filter(([name]) => !excluded.has(name))
      .map(([name, relative]) => [name, resolve(directory, relative)])
  );
}
