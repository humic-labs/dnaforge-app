import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { HARNESS_FIXTURE_FILES, REPOSITORY_ROOT } from './harness-fixture-files';

export default function setup(): void {
  const dest = join(REPOSITORY_ROOT, 'apps/desktop/public/harness-fixtures');
  mkdirSync(dest, { recursive: true });
  for (const [name, source] of Object.entries(HARNESS_FIXTURE_FILES)) {
    const src = join(REPOSITORY_ROOT, source);
    if (!existsSync(src))
      throw Error(`Sequence WebGL fixture missing: ${src}. Run the repository fixture setup.`);
    cpSync(src, join(dest, name));
  }
}
