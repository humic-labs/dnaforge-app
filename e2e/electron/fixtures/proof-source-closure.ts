import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export interface ProofSourceClosureRow {
  path: string;
  physicalPath: string;
  sha256: string;
}

function contained(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return (
    fromRoot !== '' &&
    !isAbsolute(fromRoot) &&
    fromRoot !== '..' &&
    !fromRoot.startsWith(`..${sep}`)
  );
}

function physicalInput(moduleId: string): string {
  if (
    !moduleId ||
    [...moduleId].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 || character === '#' || character === '\\';
    }) ||
    isAbsolute(moduleId) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(moduleId)
  )
    throw new Error(`Unsupported proof source module ID: ${JSON.stringify(moduleId)}`);
  const query = moduleId.indexOf('?');
  if (query === -1) return moduleId;
  if (query === 0 || moduleId.slice(query) !== '?nodeWorker')
    throw new Error(`Unsupported proof source query: ${JSON.stringify(moduleId)}`);
  return moduleId.slice(0, query);
}

export async function captureProofSourceClosure(input: {
  repository: string;
  moduleIds: readonly string[];
}): Promise<ProofSourceClosureRow[]> {
  const root = await realpath(input.repository);
  if (!input.moduleIds.length) throw new Error('Proof source closure is empty');
  if (new Set(input.moduleIds).size !== input.moduleIds.length)
    throw new Error('Duplicate proof source module ID');
  return Promise.all(
    [...input.moduleIds].sort().map(async (moduleId) => {
      const file = resolve(root, physicalInput(moduleId));
      if (!contained(root, file)) throw new Error(`Proof source escapes repository: ${moduleId}`);
      if (moduleId.includes('?')) {
        const literal = resolve(root, moduleId);
        const exists = await lstat(literal).then(
          () => true,
          (error: unknown) => {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
            throw error;
          }
        );
        if (exists) throw new Error(`Ambiguous proof source query: ${moduleId}`);
      }
      const physical = await realpath(file);
      if (!contained(root, physical))
        throw new Error(`Proof source escapes repository: ${moduleId}`);
      if (!(await stat(physical)).isFile())
        throw new Error(`Proof source is not a file: ${moduleId}`);
      return {
        path: moduleId,
        physicalPath: relative(root, physical).split(sep).join('/'),
        sha256: createHash('sha256')
          .update(await readFile(physical))
          .digest('hex'),
      };
    })
  );
}
