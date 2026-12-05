import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false,
    getPath: () => '/tmp',
    on: vi.fn(),
  },
}));

import type { LimsEntity } from '@waypoint/scientific-artifacts/shared/lims';
import { createTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import {
  allocateRegistryIdInsideTx,
  ensureDefaultIdSchemeInsideTx,
  linkLimsEntitiesInsideTx,
  linkLimsEntitiesOrExistingInsideTx,
  registerLimsEntityInsideTx,
  seedLimsBuiltinsInDb,
  updateLimsEntityInsideTx,
} from './lims-engine-core';
import {
  archiveLimsEntityInsideTx,
  restoreLimsEntityInsideTx,
  revertLimsEntityInsideTx,
} from './lims-entity-lifecycle';

interface EntityModel {
  id: string;
  kind: 'marker' | 'allele' | 'guide_rna';
  name: string;
  notes: string;
  registryId: string | null;
  tombstone: boolean;
  eventSeq: number;
  hasPriorEdit: boolean;
  history: Array<{ name: string; notes: string; tombstone: boolean }>;
}

interface LimsModel {
  entities: Map<string, EntityModel>;
  entityOrder: string[];
  activeLinks: Set<string>;
  lineageEdges: Map<string, Set<string>>;
  seenRegistryIds: Set<string>;
  step: number;
}

interface LimsReal {
  db: ReturnType<typeof createTestDb>;
}

function linkKey(fromId: string, toId: string, type: string): string {
  return `${fromId}\0${toId}\0${type}`;
}

function canReach(edges: Map<string, Set<string>>, start: string, target: string): boolean {
  const visited = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node === target) return true;
    if (visited.has(node)) continue;
    visited.add(node);
    for (const next of edges.get(node) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

function auditCount(db: ReturnType<typeof createTestDb>, subjectId: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM lims_audit WHERE subject_id = ?`)
    .get(subjectId) as { count: number };
  return row.count;
}

function assertEntityMatchesDb(
  db: ReturnType<typeof createTestDb>,
  model: EntityModel,
  returned?: LimsEntity
): void {
  const row = db
    .prepare(`SELECT id, kind, name, registry_id, fields, tombstone, event_seq, archived_at FROM lims_entity WHERE id = ?`)
    .get(model.id) as {
    id: string;
    kind: string;
    name: string;
    registry_id: string | null;
    fields: string;
    tombstone: number;
    event_seq: number;
    archived_at: number | null;
  };
  expect(row).toBeDefined();
  expect(row.kind).toBe(model.kind);
  expect(row.name).toBe(model.name);
  expect(row.registry_id).toBe(model.registryId);
  expect(Boolean(row.tombstone)).toBe(model.tombstone);
  expect(row.event_seq).toBe(model.eventSeq);
  expect((JSON.parse(row.fields) as Record<string, unknown>).notes ?? '').toBe(model.notes);
  if (model.tombstone) {
    expect(row.archived_at).not.toBeNull();
  } else {
    expect(row.archived_at).toBeNull();
  }
  if (returned) {
    expect(returned.id).toBe(model.id);
    expect(returned.registryId).toBe(model.registryId);
    expect(returned.tombstone).toBe(model.tombstone);
    expect(returned.eventSeq).toBe(model.eventSeq);
  }
}

class RegisterEntityCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(
    private readonly kind: 'marker' | 'allele' | 'guide_rna',
    private readonly noteText: string
  ) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length < 6;
  }

  run(model: LimsModel, real: LimsReal): void {
    const idx = ++model.step;
    const name = `${this.kind}-${idx}`;
    const entity = real.db.transaction(() =>
      registerLimsEntityInsideTx(real.db, {
        kind: this.kind,
        name,
        fields: { notes: this.noteText },
        workspaceId: 1,
      })
    )();

    expect(entity.registryId).not.toBeNull();
    expect(model.seenRegistryIds.has(entity.registryId!)).toBe(false);
    model.seenRegistryIds.add(entity.registryId!);

    const entry: EntityModel = {
      id: entity.id,
      kind: this.kind,
      name,
      notes: this.noteText,
      registryId: entity.registryId,
      tombstone: false,
      eventSeq: entity.eventSeq!,
      hasPriorEdit: false,
      history: [],
    };
    model.entities.set(entity.id, entry);
    model.entityOrder.push(entity.id);
    assertEntityMatchesDb(real.db, entry, entity);
  }

  toString(): string {
    return `RegisterEntity(${this.kind})`;
  }
}

class UpdateEntityCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(
    private readonly entitySeed: number,
    private readonly newNote: string
  ) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length > 0;
  }

  run(model: LimsModel, real: LimsReal): void {
    const id = model.entityOrder[Math.abs(this.entitySeed) % model.entityOrder.length];
    const entry = model.entities.get(id)!;
    const nextName = `${entry.kind}-u${++model.step}`;
    const auditsBefore = auditCount(real.db, id);

    const updated = real.db.transaction(() =>
      updateLimsEntityInsideTx(real.db, {
        id,
        expectedEventSeq: entry.eventSeq,
        name: nextName,
        fields: { notes: this.newNote },
      })
    )();

    expect(updated.eventSeq!).toBeGreaterThan(entry.eventSeq);
    expect(auditCount(real.db, id)).toBe(auditsBefore + 1);

    entry.history.push({ name: entry.name, notes: entry.notes, tombstone: entry.tombstone });
    entry.name = nextName;
    entry.notes = this.newNote;
    entry.eventSeq = updated.eventSeq!;
    entry.hasPriorEdit = true;
    assertEntityMatchesDb(real.db, entry, updated);
  }

  toString(): string {
    return `UpdateEntity(${this.entitySeed})`;
  }
}

class ArchiveEntityCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(private readonly entitySeed: number) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length > 0;
  }

  run(model: LimsModel, real: LimsReal): void {
    const id = model.entityOrder[Math.abs(this.entitySeed) % model.entityOrder.length];
    const entry = model.entities.get(id)!;
    const wasArchived = entry.tombstone;
    const auditsBefore = auditCount(real.db, id);

    const archived = real.db.transaction(() =>
      archiveLimsEntityInsideTx(real.db, { id, expectedEventSeq: entry.eventSeq })
    )();

    if (wasArchived) {
      expect(archived.eventSeq).toBe(entry.eventSeq);
      expect(auditCount(real.db, id)).toBe(auditsBefore);
    } else {
      expect(archived.eventSeq!).toBeGreaterThan(entry.eventSeq);
      expect(auditCount(real.db, id)).toBe(auditsBefore + 1);
      entry.history.push({ name: entry.name, notes: entry.notes, tombstone: entry.tombstone });
      entry.tombstone = true;
      entry.eventSeq = archived.eventSeq!;
      entry.hasPriorEdit = true;
    }
    assertEntityMatchesDb(real.db, entry, archived);
  }

  toString(): string {
    return `ArchiveEntity(${this.entitySeed})`;
  }
}

class RestoreEntityCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(private readonly entitySeed: number) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length > 0;
  }

  run(model: LimsModel, real: LimsReal): void {
    const id = model.entityOrder[Math.abs(this.entitySeed) % model.entityOrder.length];
    const entry = model.entities.get(id)!;
    const wasArchived = entry.tombstone;

    const result = real.db.transaction(() =>
      restoreLimsEntityInsideTx(real.db, { id, expectedEventSeq: entry.eventSeq })
    )();

    if (!wasArchived) {
      expect(result.restored).toBe(false);
      expect(result.entity.eventSeq).toBe(entry.eventSeq);
    } else {
      expect(result.restored).toBe(true);
      expect(result.entity.eventSeq!).toBeGreaterThan(entry.eventSeq);
      entry.history.push({ name: entry.name, notes: entry.notes, tombstone: entry.tombstone });
      entry.tombstone = false;
      entry.eventSeq = result.entity.eventSeq!;
      entry.hasPriorEdit = true;
    }
    assertEntityMatchesDb(real.db, entry, result.entity);

    const secondRestore = real.db.transaction(() =>
      restoreLimsEntityInsideTx(real.db, { id, expectedEventSeq: entry.eventSeq })
    )();
    expect(secondRestore.restored).toBe(false);
    expect(secondRestore.entity.eventSeq).toBe(entry.eventSeq);
  }

  toString(): string {
    return `RestoreEntity(${this.entitySeed})`;
  }
}

class RevertEntityCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(private readonly entitySeed: number) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length > 0;
  }

  run(model: LimsModel, real: LimsReal): void {
    const id = model.entityOrder[Math.abs(this.entitySeed) % model.entityOrder.length];
    const entry = model.entities.get(id)!;
    const auditsBefore = auditCount(real.db, id);

    const result = real.db.transaction(() =>
      revertLimsEntityInsideTx(real.db, { id, expectedEventSeq: entry.eventSeq })
    )();

    if (!entry.hasPriorEdit) {
      expect(result.reverted).toBe(false);
      expect(result.reason).toBe('no-prior-edit');
      expect(auditCount(real.db, id)).toBe(auditsBefore);
    } else {
      expect(result.reverted).toBe(true);
      expect(result.entity.eventSeq!).toBeGreaterThan(entry.eventSeq);
      expect(auditCount(real.db, id)).toBe(auditsBefore + 1);
      const prev = entry.history[entry.history.length - 1];
      entry.history.push({ name: entry.name, notes: entry.notes, tombstone: entry.tombstone });
      entry.name = prev.name;
      entry.notes = prev.notes;
      entry.tombstone = prev.tombstone;
      entry.eventSeq = result.entity.eventSeq!;
    }
    assertEntityMatchesDb(real.db, entry, result.entity);
  }

  toString(): string {
    return `RevertEntity(${this.entitySeed})`;
  }
}

class LinkEntitiesCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(
    private readonly fromSeed: number,
    private readonly toSeed: number,
    private readonly relType: 'associated_with' | 'derives_from' | 'references'
  ) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length >= 2;
  }

  run(model: LimsModel, real: LimsReal): void {
    const fromId = model.entityOrder[Math.abs(this.fromSeed) % model.entityOrder.length];
    const toId = model.entityOrder[Math.abs(this.toSeed) % model.entityOrder.length];
    const from = model.entities.get(fromId)!;
    const to = model.entities.get(toId)!;

    if (fromId === toId) {
      expect(() =>
        real.db.transaction(() =>
          linkLimsEntitiesInsideTx(real.db, { fromEntityId: fromId, toEntityId: toId, type: this.relType })
        )()
      ).toThrow(/cannot point an entity at itself/i);
      return;
    }

    if (from.tombstone || to.tombstone) {
      expect(() =>
        real.db.transaction(() =>
          linkLimsEntitiesInsideTx(real.db, { fromEntityId: fromId, toEntityId: toId, type: this.relType })
        )()
      ).toThrow(/archived/i);
      return;
    }

    const key = linkKey(fromId, toId, this.relType);
    if (this.relType === 'derives_from' && !model.activeLinks.has(key) && canReach(model.lineageEdges, toId, fromId)) {
      expect(() =>
        real.db.transaction(() =>
          linkLimsEntitiesOrExistingInsideTx(real.db, {
            fromEntityId: fromId,
            toEntityId: toId,
            type: this.relType,
          })
        )()
      ).toThrow(/cycle/i);
      return;
    }

    const first = real.db.transaction(() =>
      linkLimsEntitiesOrExistingInsideTx(real.db, {
        fromEntityId: fromId,
        toEntityId: toId,
        type: this.relType,
      })
    )();
    const second = real.db.transaction(() =>
      linkLimsEntitiesOrExistingInsideTx(real.db, {
        fromEntityId: fromId,
        toEntityId: toId,
        type: this.relType,
      })
    )();

    expect(second.id).toBe(first.id);
    model.activeLinks.add(key);
    if (this.relType === 'derives_from') {
      const set = model.lineageEdges.get(fromId) ?? new Set<string>();
      set.add(toId);
      model.lineageEdges.set(fromId, set);
    }

    const activeCount = (
      real.db
        .prepare(
          `SELECT COUNT(*) AS count FROM lims_link
           WHERE from_entity_id = ? AND to_entity_id = ? AND type = ? AND tombstone = 0`
        )
        .get(fromId, toId, this.relType) as { count: number }
    ).count;
    expect(activeCount).toBe(1);
  }

  toString(): string {
    return `LinkEntities(${this.relType})`;
  }
}

class StaleSeqRejectionCmd implements fc.Command<LimsModel, LimsReal> {
  constructor(private readonly entitySeed: number) {}

  check(model: Readonly<LimsModel>): boolean {
    return model.entityOrder.length > 0;
  }

  run(model: LimsModel, real: LimsReal): void {
    const id = model.entityOrder[Math.abs(this.entitySeed) % model.entityOrder.length];
    const entry = model.entities.get(id)!;
    const staleSeq = entry.eventSeq + 100;
    expect(() =>
      real.db.transaction(() =>
        archiveLimsEntityInsideTx(real.db, { id, expectedEventSeq: staleSeq })
      )()
    ).toThrow(/changed/i);
    assertEntityMatchesDb(real.db, entry);
  }

  toString(): string {
    return `StaleSeqRejection(${this.entitySeed})`;
  }
}

describe('LIMS entity lifecycle and registry ID allocation properties', () => {
  const commandArbs = [
    fc
      .tuple(
        fc.constantFrom<'marker' | 'allele' | 'guide_rna'>('marker', 'allele', 'guide_rna'),
        fc.stringMatching(/^[a-z0-9 ]{0,16}$/)
      )
      .map(([kind, note]) => new RegisterEntityCmd(kind, note)),
    fc
      .tuple(fc.integer({ min: 0, max: 10 }), fc.stringMatching(/^[a-z0-9 ]{1,16}$/))
      .map(([seed, note]) => new UpdateEntityCmd(seed, note)),
    fc.integer({ min: 0, max: 10 }).map((seed) => new ArchiveEntityCmd(seed)),
    fc.integer({ min: 0, max: 10 }).map((seed) => new RestoreEntityCmd(seed)),
    fc.integer({ min: 0, max: 10 }).map((seed) => new RevertEntityCmd(seed)),
    fc
      .tuple(
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        fc.constantFrom<'associated_with' | 'derives_from' | 'references'>(
          'associated_with',
          'derives_from',
          'references'
        )
      )
      .map(([a, b, rel]) => new LinkEntitiesCmd(a, b, rel)),
    fc.integer({ min: 0, max: 10 }).map((seed) => new StaleSeqRejectionCmd(seed)),
  ];

  it('maintains register, update, archive, restore, revert, and link invariants across fc.commands SQLite transactions', () => {
    const db = createTestDb();
    try {
      ensureSchema(db, ':memory:');
      seedLimsBuiltinsInDb(db);
      db.prepare(
        `INSERT INTO workspaces (id, name, path, created_at, access_mode)
         VALUES (1, 'LIMS PBT Project', '/tmp/lims-pbt-ws', 1, 'writable')`
      ).run();

      fc.assert(
        fc.property(fc.commands(commandArbs, { maxCommands: 25 }), (cmds) => {
          db.exec('DELETE FROM lims_link; DELETE FROM lims_entity; DELETE FROM lims_audit;');
          const setup = () => ({
            model: {
              entities: new Map<string, EntityModel>(),
              entityOrder: [],
              activeLinks: new Set<string>(),
              lineageEdges: new Map<string, Set<string>>(),
              seenRegistryIds: new Set<string>(),
              step: 0,
            },
            real: { db },
          });
          fc.modelRun(setup, cmds);
        }),
        { numRuns: 35 }
      );
    } finally {
      db.close();
    }
  });

  it('allocateRegistryIdInsideTx yields strictly increasing, unique formatted IDs per kind', () => {
    const db = createTestDb();
    try {
      ensureSchema(db, ':memory:');
      seedLimsBuiltinsInDb(db);
      db.prepare(
        `INSERT INTO workspaces (id, name, path, created_at, access_mode)
         VALUES (1, 'LIMS PBT Project', '/tmp/lims-pbt-ws', 1, 'writable')`
      ).run();

      fc.assert(
        fc.property(
          fc.constantFrom('marker', 'allele', 'guide_rna', 'custom_kind_a', 'custom_kind_b'),
          fc.integer({ min: 2, max: 15 }),
          (kind, count) => {
            const allocated = db.transaction(() => {
              ensureDefaultIdSchemeInsideTx(db, kind);
              const ids: string[] = [];
              for (let i = 0; i < count; i++) {
                const id = allocateRegistryIdInsideTx(db, kind, 1000 + i);
                expect(id).not.toBeNull();
                ids.push(id!);
              }
              return ids;
            })();

            expect(new Set(allocated).size).toBe(count);
            for (let i = 1; i < allocated.length; i++) {
              const prevNum = Number(allocated[i - 1].match(/(\d+)$/)![1]);
              const currNum = Number(allocated[i].match(/(\d+)$/)![1]);
              expect(currNum).toBeGreaterThan(prevNum);
              expect(allocated[i] > allocated[i - 1]).toBe(true);
            }
          }
        ),
        { numRuns: 40 }
      );
    } finally {
      db.close();
    }
  });
});
