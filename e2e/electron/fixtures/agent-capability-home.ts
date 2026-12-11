import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function readRecords<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

export function createCapabilityHome<Invocation, Operation>(provider: string, homeName: string) {
  const rootDir = mkdtempSync(join(tmpdir(), `e2e2565-capability-${provider}-`));
  const executablePath = join(rootDir, provider);
  const homeDirectory = join(rootDir, homeName);
  const records = join(homeDirectory, 'e2e-records');
  const statePath = join(records, 'state.json');
  const invocationsPath = join(records, 'invocations.jsonl');
  const operationsPath = join(records, 'operations.jsonl');
  mkdirSync(records, { recursive: true });

  return {
    rootDir,
    homeDirectory,
    statePath,
    invocationsPath,
    operationsPath,
    install<Args extends unknown[]>(
      program: (...args: Args) => Promise<void>,
      args: Args,
      initialState?: object
    ) {
      const restoreState = () => {
        if (initialState) writeFileSync(statePath, JSON.stringify(initialState));
      };
      restoreState();
      writeFileSync(
        executablePath,
        `#!/usr/bin/env node\n(${program.toString()})(...${JSON.stringify(args)});\n`
      );
      chmodSync(executablePath, 0o755);
      return {
        executablePath,
        readInvocations: () => readRecords<Invocation>(invocationsPath),
        readOperations: () => readRecords<Operation>(operationsPath),
        resetRecords() {
          rmSync(invocationsPath, { force: true });
          rmSync(operationsPath, { force: true });
          restoreState();
        },
        cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
      };
    },
  };
}
