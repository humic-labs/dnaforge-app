import { createHash } from 'node:crypto';

export function bundleContentSha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export class BundleFilePaths {
  private readonly exact = new Set<string>();
  private readonly folded = new Set<string>();

  record(path: string, label: string, errors: string[]): boolean {
    const folded = path.toLocaleLowerCase('en-US');
    const duplicate = this.exact.has(path);
    const collision = this.folded.has(folded);
    if (duplicate) errors.push(`${label} is duplicated`);
    if (collision) errors.push(`${label} collides case-insensitively`);
    this.exact.add(path);
    this.folded.add(folded);
    return !duplicate && !collision;
  }
}
