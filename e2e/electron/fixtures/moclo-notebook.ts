import { join } from 'node:path';
import { cpSync, mkdirSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import type { TestWorkspace } from './git-workspace';

export const STANDARD_SAMPLES_BUNDLE = join(
  __dirname,
  '../../../apps/desktop/resources/sample-workspaces/standard-samples/workspace'
);

export const MOCLO_NOTEBOOK_DIR =
  'notebooks/MoClo Golden Gate — red fluorescent transcription unit';

export const MOCLO_NOTEBOOK_TITLE = 'MoClo Golden Gate — red fluorescent transcription unit';

export const MOCLO_CIDAR_KIT_DIR = 'sequences/kits/moclo-cidar';
export const MOCLO_CIDAR_DEFINITION = '.forge/moclo-kits/cidar.json';
export const MOCLO_YTK_KIT_DIR = 'sequences/kits/moclo-ytk';
export const MOCLO_YTK_DEFINITION = '.forge/moclo-kits/ytk.json';

function countGenBankFiles(dir: string): number {
  return readdirSync(dir, { withFileTypes: true }).reduce((count, entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return count + countGenBankFiles(path);
    return count + (entry.name.endsWith('.gb') || entry.name.endsWith('.gbk') ? 1 : 0);
  }, 0);
}

export function seedMocloNotebookWorkspace(ws: TestWorkspace): void {
  const notebookSrc = join(STANDARD_SAMPLES_BUNDLE, MOCLO_NOTEBOOK_DIR);
  if (!existsSync(notebookSrc)) {
    throw new Error(`MoClo standard-samples notebook missing: ${notebookSrc}`);
  }
  const notebookDest = join(ws.dir, MOCLO_NOTEBOOK_DIR);
  mkdirSync(notebookDest, { recursive: true });
  cpSync(notebookSrc, notebookDest, { recursive: true });

  const kitSrc = join(STANDARD_SAMPLES_BUNDLE, MOCLO_CIDAR_KIT_DIR);
  if (!existsSync(kitSrc)) {
    throw new Error(`MoClo CIDAR kit missing: ${kitSrc}`);
  }
  const kitDest = join(ws.dir, MOCLO_CIDAR_KIT_DIR);
  const gbCount = countGenBankFiles(kitSrc);
  if (gbCount < 1) {
    throw new Error(`MoClo CIDAR kit had no .gb/.gbk files under ${kitSrc}`);
  }
  mkdirSync(kitDest, { recursive: true });
  cpSync(kitSrc, kitDest, { recursive: true });

  const definitionSrc = join(STANDARD_SAMPLES_BUNDLE, MOCLO_CIDAR_DEFINITION);
  if (!existsSync(definitionSrc)) {
    throw new Error(`MoClo CIDAR definition missing: ${definitionSrc}`);
  }
  const definitionDest = join(ws.dir, MOCLO_CIDAR_DEFINITION);
  mkdirSync(join(definitionDest, '..'), { recursive: true });
  cpSync(definitionSrc, definitionDest);

  ws.git('add .');
  ws.git('commit -m "seed MoClo Golden Gate notebook from standard-samples"');
}

export function seedYtkMocloFactoryWorkspace(ws: TestWorkspace): void {
  const kitSrc = join(STANDARD_SAMPLES_BUNDLE, MOCLO_YTK_KIT_DIR);
  const definitionSrc = join(STANDARD_SAMPLES_BUNDLE, MOCLO_YTK_DEFINITION);
  if (!existsSync(kitSrc)) throw new Error(`MoClo YTK kit missing: ${kitSrc}`);
  if (!existsSync(definitionSrc)) {
    throw new Error(`MoClo YTK definition missing: ${definitionSrc}`);
  }
  const gbCount = countGenBankFiles(kitSrc);
  if (gbCount !== 96) {
    throw new Error(`MoClo YTK fixture must contain 96 GenBank packages; found ${gbCount}.`);
  }

  const kitDest = join(ws.dir, MOCLO_YTK_KIT_DIR);
  const definitionDest = join(ws.dir, MOCLO_YTK_DEFINITION);
  mkdirSync(kitDest, { recursive: true });
  mkdirSync(join(definitionDest, '..'), { recursive: true });
  cpSync(kitSrc, kitDest, { recursive: true });
  cpSync(definitionSrc, definitionDest);

  ws.git('add .');
  ws.git('commit -m "seed complete YTK MoClo factory from standard-samples"');
}

export function loadMocloNotebookTipTapDoc(): unknown {
  const raw = JSON.parse(
    readFileSync(join(STANDARD_SAMPLES_BUNDLE, MOCLO_NOTEBOOK_DIR, '.forge/notebook.json'), 'utf-8')
  ) as { content: unknown };
  return raw.content;
}
