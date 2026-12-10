import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSyntheticNativeExportZip } from '../../../apps/desktop/src/main/benchling-migration/__fixtures__/native-export-zip-fixture';

export function genbank(
  id: string,
  bases: string,
  topology: 'linear' | 'circular' = 'linear'
): string {
  return `LOCUS       ${id}       ${bases.length} bp    DNA     ${topology}\nDEFINITION  ${id}.\nFEATURES             Location/Qualifiers\nORIGIN\n${bases ? `        1 ${bases}\n` : ''}//\n`;
}

export function writeNativeZip(
  root: string,
  name: string,
  entries: Parameters<typeof buildSyntheticNativeExportZip>[0]
): string {
  const path = join(root, name);
  writeFileSync(path, buildSyntheticNativeExportZip(entries).bytes);
  return path;
}
