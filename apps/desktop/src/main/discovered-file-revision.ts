import type { BigIntStats } from 'node:fs';

export function discoveredFileRevision(stat: BigIntStats): string {
  if (!stat.isFile()) throw new Error('Expected a regular discovered file.');
  return [stat.dev, stat.ino, stat.size, stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs].join(':');
}
