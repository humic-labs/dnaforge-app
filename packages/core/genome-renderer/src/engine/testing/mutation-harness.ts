import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import ts from 'typescript';
import { expect, it } from 'vitest';

export interface SourceMutation {
  before: string;
  after: string;
  method?: string;
}

type MutationCase<T> = readonly [
  name: string,
  mutation: SourceMutation,
  check: (engine: T) => void | Promise<void>,
];

function methodRange(contents: string, method: string): readonly [number, number] {
  const file = ts.createSourceFile('engine.ts', contents, ts.ScriptTarget.Latest, true);
  const methods = file.statements
    .filter(ts.isClassDeclaration)
    .flatMap((declaration) => [...declaration.members])
    .filter(ts.isMethodDeclaration)
    .filter((member) => member.name.getText(file) === method);
  if (methods.length !== 1) throw new Error(`Expected one method named ${method}`);
  return [methods[0].getStart(file), methods[0].end];
}

export function applyMutation(contents: string, { before, after, method }: SourceMutation): string {
  const [start, end] = method ? methodRange(contents, method) : [0, contents.length];
  const parts = contents.slice(start, end).split(before);
  if (!before || parts.length !== 2)
    throw new Error(`Expected one source mutation site: ${before}`);
  return contents.slice(0, start) + parts.join(after) + contents.slice(end);
}

async function loadEngineVariant<T>(file: URL, mutation?: SourceMutation): Promise<T> {
  const path = fileURLToPath(file);
  const original = readFileSync(path, 'utf8');
  const contents = mutation ? applyMutation(original, mutation) : original;
  const result = buildSync({
    stdin: { contents, resolveDir: dirname(path), sourcefile: path, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`
  );
}

export function testEngineMutations<T>(source: URL, cases: readonly MutationCase<T>[]): void {
  it.each(cases)('%s', async (_name, mutation, check) => {
    const engine = await loadEngineVariant<T>(source, mutation);
    await expect(Promise.resolve().then(() => check(engine))).rejects.toMatchObject({
      name: 'AssertionError',
    });
  });

  it('the unmodified module satisfies every property', async () => {
    const engine = await loadEngineVariant<T>(source);
    for (const [, , check] of cases) await check(engine);
  });
}
