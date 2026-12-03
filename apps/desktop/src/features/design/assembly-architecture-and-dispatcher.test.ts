// @vitest-environment node

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createAssemblyDispatcher } from './assembly-engine/dispatcher';
import { useDesignStore } from './store';
import type { GoldenGateJunction, SequenceDesign } from './types';

function makeDesign(overrides: Partial<SequenceDesign> = {}): SequenceDesign {
  return {
    id: 'design-1',
    name: 'Test Assembly',
    assemblyMethod: 'gibson',
    topology: 'circular',
    regions: [
      {
        id: 'r1',
        sourceSequenceId: 's1',
        sourceSequenceName: 'Part 1',
        sourceStart: 0,
        sourceEnd: 120,
        sequence: 'ATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGT',
        annotations: [],
      },
      {
        id: 'r2',
        sourceSequenceId: 's2',
        sourceSequenceName: 'Part 2',
        sourceStart: 0,
        sourceEnd: 120,
        sequence: 'GCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGCATGCGTACGTTAGCTAGCTAGC',
        annotations: [],
      },
    ],
    spacers: [],
    homologyRegions: [],
    designPrimers: [],
    validationErrors: [],
    assemblyState: 'drafting',
    status: 'draft',
    version: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...collectFiles(full));
    } else if (
      /\.(?:ts|tsx)$/.test(entry.name) &&
      !/\.(?:test|spec)\.(?:ts|tsx)$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

describe('assembly feature layering and SequenceDesign dispatcher invariants', () => {
  it('enforces zero runtime import cycles across assembly, design, primer, alignment, and structure features', () => {
    const featuresRoot = path.resolve(__dirname, '..');
    const targetFeatures = new Set([
      'design',
      'assembly',
      'assembly-panel',
      'junction-workbench',
      'primers',
      'alignment-manager',
      'structure-drawer',
    ]);
    const adj = new Map<string, Set<string>>([...targetFeatures].map((f) => [f, new Set()]));

    for (const feature of targetFeatures) {
      for (const file of collectFiles(path.join(featuresRoot, feature))) {
        const src = fs.readFileSync(file, 'utf8');
        const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node): void => {
          let spec: string | null = null;
          let typeOnly = false;
          if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            spec = node.moduleSpecifier.text;
            typeOnly =
              Boolean(node.importClause?.isTypeOnly) ||
              Boolean(
                node.importClause?.namedBindings &&
                  ts.isNamedImports(node.importClause.namedBindings) &&
                  node.importClause.namedBindings.elements.length > 0 &&
                  node.importClause.namedBindings.elements.every((el) => el.isTypeOnly)
              );
          } else if (
            ts.isExportDeclaration(node) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
          ) {
            spec = node.moduleSpecifier.text;
            typeOnly = Boolean(node.isTypeOnly);
          }
          if (spec && spec.startsWith('.') && !typeOnly) {
            const resolved = path.resolve(path.dirname(file), spec);
            const rel = path.relative(featuresRoot, resolved).split(path.sep);
            const target = rel[0];
            if (target && targetFeatures.has(target) && target !== feature) {
              adj.get(feature)!.add(target);
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
    }

    let nextIndex = 0;
    const indices = new Map<string, number>();
    const lowlink = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const cycles: string[][] = [];

    const strongconnect = (vertex: string): void => {
      indices.set(vertex, nextIndex);
      lowlink.set(vertex, nextIndex);
      nextIndex += 1;
      stack.push(vertex);
      onStack.add(vertex);
      for (const neighbor of adj.get(vertex) ?? []) {
        if (!indices.has(neighbor)) {
          strongconnect(neighbor);
          lowlink.set(vertex, Math.min(lowlink.get(vertex)!, lowlink.get(neighbor)!));
        } else if (onStack.has(neighbor)) {
          lowlink.set(vertex, Math.min(lowlink.get(vertex)!, indices.get(neighbor)!));
        }
      }
      if (lowlink.get(vertex) === indices.get(vertex)) {
        const component: string[] = [];
        for (;;) {
          const popped = stack.pop()!;
          onStack.delete(popped);
          component.push(popped);
          if (popped === vertex) break;
        }
        if (component.length > 1) cycles.push(component.sort());
      }
    };

    for (const vertex of targetFeatures) {
      if (!indices.has(vertex)) strongconnect(vertex);
    }

    expect(cycles).toEqual([]);
  });

  it('evicts aborted or refused idempotency entries and bounds the idempotency cache', async () => {
    let current = makeDesign();
    let releaseValidate!: () => void;
    let calls = 0;

    const dispatcher = createAssemblyDispatcher(
      {
        getDesign: (id) => (id === current.id ? current : undefined),
        updateDesign: (id, updater) => {
          if (id === current.id) current = updater(current);
        },
        setPendingDispatchId: vi.fn(),
      },
      {
        validate: async () => {
          calls += 1;
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              releaseValidate = resolve;
            });
          }
          return { validationErrors: [] };
        },
      }
    );

    const first = dispatcher.dispatch({
      type: 'validate',
      designId: current.id,
      idempotencyKey: 'retry-after-abort',
    });
    await Promise.resolve();
    first.abort();
    releaseValidate();
    const firstOutcome = await first.result;
    expect(firstOutcome.ok).toBe(false);

    const retry = dispatcher.dispatch({
      type: 'validate',
      designId: current.id,
      idempotencyKey: 'retry-after-abort',
    });
    const retryOutcome = await retry.result;
    expect(retryOutcome.ok).toBe(true);
    expect(calls).toBe(2);

    for (let index = 0; index < 300; index += 1) {
      const outcome = await dispatcher.dispatch({
        type: 'setEnzymeStrategy',
        designId: current.id,
        strategy: index % 2 === 0 ? { method: 'nebuilder' } : { method: 'gibson' },
        idempotencyKey: `k-${index}`,
      }).result;
      expect(outcome.ok).toBe(true);
    }
    const versionBeforeEvictedKey = current.version;
    const replayEvicted = await dispatcher.dispatch({
      type: 'setEnzymeStrategy',
      designId: current.id,
      strategy: { method: 'nebuilder' },
      idempotencyKey: 'k-0',
    }).result;
    expect(replayEvicted.ok).toBe(true);
    expect(current.version).toBeGreaterThan(versionBeforeEvictedKey);
  });

  it('refuses stale async validate commits when the design mutated concurrently', async () => {
    let current = makeDesign({ version: 1 });
    let releaseValidate!: () => void;

    const dispatcher = createAssemblyDispatcher(
      {
        getDesign: (id) => (id === current.id ? current : undefined),
        updateDesign: (id, updater) => {
          if (id === current.id) current = updater(current);
        },
        setPendingDispatchId: vi.fn(),
      },
      {
        validate: async () => {
          await new Promise<void>((resolve) => {
            releaseValidate = resolve;
          });
          return {
            validationErrors: [],
            updates: { name: 'stale-overwrite' },
          };
        },
      }
    );

    const pending = dispatcher.dispatch({ type: 'validate', designId: current.id });
    await Promise.resolve();
    current = { ...current, name: 'fresh-user-edit', version: 2 };
    releaseValidate();

    const outcome = await pending.result;
    expect(outcome.ok).toBe(false);
    expect(current.name).toBe('fresh-user-edit');
    expect(current.version).toBe(2);
  });

  it('preserves intrinsic restriction-digest validation errors when updating Golden Gate junction offsets', () => {
    const rdError = 'Restriction-digest overhang mismatch at boundary.';
    const junctions: GoldenGateJunction[] = [
      {
        junctionIndex: 0,
        junctionPosition: 120,
        offset: 0,
        overhangStart: 118,
        overhangEnd: 122,
        overhang: 'ACGT',
        source: { type: 'pcr-designed' },
        isValid: true,
      },
      {
        junctionIndex: 1,
        junctionPosition: 240,
        offset: 0,
        overhangStart: 238,
        overhangEnd: 242,
        overhang: 'TGCA',
        isValid: false,
        validationError: rdError,
        source: {
          type: 'rd-fixed',
          fromRegionIndex: 1,
        },
      },
    ];
    const design = makeDesign({
      id: 'gg-rd-design',
      assemblyMethod: 'goldengate',
      goldenGateConfig: { enzyme: 'BsaI' },
      goldenGateJunctions: junctions,
    });
    useDesignStore.setState({ designs: { [design.id]: design } });

    useDesignStore.getState().updateGoldenGateOffset(design.id, 0, 2);

    const updated = useDesignStore.getState().designs[design.id];
    expect(updated.goldenGateJunctions?.[0]?.offset).toBe(2);
    expect(updated.goldenGateJunctions?.[1]?.isValid).toBe(false);
    expect(updated.goldenGateJunctions?.[1]?.validationError).toBe(rdError);
  });
});
