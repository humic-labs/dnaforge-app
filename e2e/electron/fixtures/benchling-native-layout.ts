import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSyntheticNativeExportZip } from '../../../apps/desktop/src/main/benchling-migration/__fixtures__/native-export-zip-fixture';
import { SYNTHETIC_STRAIN_TEXT } from '../../../apps/desktop/src/main/benchling-migration/__fixtures__/native-record-fixtures';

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

export function gitAt(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

export function seedOrdinaryNativeWorkspace(root: string, managedGit: boolean): void {
  mkdirSync(join(root, '.forge'), { recursive: true });
  const records = [
    { id: 'native-exact', name: 'Keep my native name', bases: 'AACCGG' },
    {
      id: 'provider-equal',
      name: 'Equal provider name',
      bases: 'AATTCG',
      providerId: 'seq_V2EQUAL',
    },
    {
      id: 'provider-changed',
      name: 'Changed provider name',
      bases: 'TTGGCC',
      providerId: 'seq_V2CHANGED',
    },
  ];
  writeFileSync(
    join(root, '.forge/catalog.json'),
    JSON.stringify({
      schema: 'dnaforge.native-workspace-manifest.v2',
      entities: records.map((record) => ({
        id: record.id,
        type: 'sequence',
        name: record.name,
        placement: {
          kind: 'catalog-record',
          parentRelativePath: 'Registry',
          displayName: record.name,
          catalogType: 'sequence',
          presentationKind: 'sequence',
        },
        lims: {
          kind: 'dna_sequence',
          name: record.name,
          registrationStatus: 'tracked',
          domainStatus: null,
          createdAt: 0,
          fields: {
            sequence: {
              mode: 'inline',
              bases: record.bases,
              length: record.bases.length,
              topology: 'linear',
            },
          },
        },
        ...(record.providerId
          ? {
              sourceIdentities: [
                {
                  provider: 'benchling',
                  objectClass: 'sequence',
                  stableObjectId: record.providerId,
                  bindingKind: 'reviewed',
                },
              ],
            }
          : {}),
      })),
      links: [],
    })
  );
  mkdirSync(join(root, 'Yeast'), { recursive: true });
  writeFileSync(join(root, 'Yeast/Collision.gb'), 'unmanaged unrelated file');
  writeFileSync(join(root, 'staged.txt'), 'original staged file');
  writeFileSync(join(root, 'unstaged.txt'), 'original unstaged file');
  if (managedGit) {
    gitAt(root, 'init');
    gitAt(root, 'config', 'user.name', 'Native Layout Test');
    gitAt(root, 'config', 'user.email', 'test@example.invalid');
    gitAt(root, 'add', '.');
    gitAt(root, 'commit', '-m', 'Test workspace baseline');
  }
  writeFileSync(join(root, 'staged.txt'), 'unrelated staged edit');
  if (managedGit) gitAt(root, 'add', 'staged.txt');
  writeFileSync(join(root, 'unstaged.txt'), 'unrelated unstaged edit');
}

export function writeNativeLayoutExport(root: string): string {
  return writeNativeZip(root, 'Native layout.zip', [
    { path: 'Yeast/YEN1 (seq_V2YEN1).gb', bytes: genbank('seq_V2YEN1', 'ACGTACGT', 'circular') },
    { path: 'Yeast/Same (seq_V2SAME1).gb', bytes: genbank('seq_V2SAME1', 'TTTTAAAA') },
    { path: 'Yeast/Same (seq_V2SAME2).gb', bytes: genbank('seq_V2SAME2', 'GGGGCCCC') },
    { path: 'Yeast/Collision (seq_V2COLLISION).gb', bytes: genbank('seq_V2COLLISION', 'GATTACAG') },
    { path: 'Yeast/Link incoming (seq_V2EXACT).gb', bytes: genbank('seq_V2EXACT', 'AACCGG') },
    { path: 'Yeast/Equal incoming (seq_V2EQUAL).gb', bytes: genbank('seq_V2EQUAL', 'AATTCG') },
    {
      path: 'Yeast/Changed incoming (seq_V2CHANGED).gb',
      bytes: genbank('seq_V2CHANGED', 'CCGGAATT'),
    },
    { path: 'Yeast/Shared (seq_V2SHARED).gb', bytes: genbank('seq_V2SHARED', 'CCGGTTAA') },
    { path: 'Other/Shared (seq_V2SHARED).gb', bytes: genbank('seq_V2SHARED', 'CCGGTTAA') },
    { path: 'Yeast/PCY732 (bfi_V2STRAIN).txt', bytes: SYNTHETIC_STRAIN_TEXT },
    { path: 'Yeast/Needs sequence (seq_V2EMPTY).gb', bytes: genbank('seq_V2EMPTY', '') },
    {
      path: 'Yeast/Growth protocol (etr_V2NOTE).html',
      bytes:
        '<html><body><h1>Growth protocol</h1><p>Native notebook attachment</p><img src="Growth protocol (etr_V2NOTE) attachment.png" alt="Native attachment"/></body></html>',
    },
    {
      path: 'Yeast/Growth protocol (etr_V2NOTE) attachment.png',
      bytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64'
      ),
    },
  ]);
}

export function writeNotebookFidelityExport(root: string): string {
  return writeNativeZip(root, 'Notebook fidelity.zip', [
    {
      path: 'Notebook fidelity (etr_FIDELITY).html',
      bytes: `<!doctype html><html><body>
        <h1>Notebook fidelity</h1>
        <p>A static imported figure and an exported calculation result.</p>
        <svg xmlns="http://www.w3.org/2000/svg" aria-label="Imported SVG figure" viewBox="0 0 120 60" width="120" height="60">
          <defs><rect id="blue-background" x="0" y="0" width="120" height="60" fill="#1166cc"/></defs>
          <use xlink:href="#blue-background"/>
          <circle cx="60" cy="30" r="20" fill="#ffbb22"/>
          <text x="8" y="55" fill="#ffffff">10&nbsp;&micro;l</text>
        </svg>
        <table><tr><td>7</td><td data-formula="=BENCHLING_ONLY(A1)">42</td></tr></table>
        <svg xmlns="http://www.w3.org/2000/svg" aria-label="Unavailable imported SVG" viewBox="0 0 120 60">
          <image href="https://example.invalid/figure.png" width="120" height="60"/>
        </svg>
      </body></html>`,
    },
  ]);
}
