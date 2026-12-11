import { runInTemporaryDirectory } from '../../test/fixtures/temporary-directories';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readCodexConfiguredMcpServerNames } from './detect';

it('reads the complete finite CLI configuration when metadata exceeds the default process buffer', async () => {
  return runInTemporaryDirectory('codex-mcp-metadata-', async (root) => {
    const vendorDir = join(root, '@openai', 'codex');
    await mkdir(vendorDir, { recursive: true });
    const executable = join(vendorDir, 'metadata.cjs');
    await writeFile(
      executable,
      'process.stdout.write(JSON.stringify([{name:"personal.large",detail:"x".repeat(2*1024*1024)},{name:"dnaforge"}]));\n'
    );
    await expect(readCodexConfiguredMcpServerNames(executable)).resolves.toEqual([
      'dnaforge',
      'personal.large',
    ]);
  });
});
