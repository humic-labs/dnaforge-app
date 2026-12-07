import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const destination = process.argv[2];
if (!destination || process.argv.length !== 3) {
  throw new Error('Usage: node fetch-traces.mjs <fixture-cache-directory>');
}
const manifest = JSON.parse(await readFile(new URL('manifest.json', import.meta.url), 'utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = resolve(destination);
await mkdir(directory, { recursive: true });
for (const read of manifest.cases.flatMap(entry => entry.reads)) {
  const output = join(directory, read.file);
  let existing;
  try {
    existing = await readFile(output);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing) {
    if (sha256(existing) !== read.sha256) throw new Error('Unexpected cached content in ' + output);
    continue;
  }

  const response = await fetch(read.url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('Could not fetch ' + read.file + ' (HTTP ' + response.status + ')');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== read.sha256) throw new Error('Digest mismatch for ' + read.file);
  const temporary = await mkdtemp(join(directory, '.sanger-'));
  try {
    const partial = join(temporary, read.file);
    await writeFile(partial, bytes);
    await rename(partial, output);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  console.log(read.file);
}
