// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { HostedCapabilityError } from './errors';
import { createHostedLims } from './lims';
import { createHostedMemoryDb } from './memory-db';

describe('hosted LIMS', () => {
  it('starts empty and persists real registrations', async () => {
    const lims = createHostedLims();
    await expect(lims.queryEntities()).resolves.toEqual([]);
    const page = await lims.queryRegistrySummaries();
    expect(page.summaries).toEqual([]);
    expect(page.totalCount).toBe(0);

    const created = await lims.registerEntity({
      id: 'ws1::page-1',
      kind: 'notebook',
      name: 'Notes',
      fields: { packagePath: '/hosted/ws/Notes' },
      registrationStatus: 'registered',
    });
    expect(created.id).toBe('ws1::page-1');
    await expect(lims.queryEntities({ id: 'ws1::page-1' })).resolves.toEqual([
      expect.objectContaining({ id: 'ws1::page-1', kind: 'notebook', name: 'Notes' }),
    ]);
    const summaries = await lims.queryRegistrySummaries({ kind: 'notebook' });
    expect(summaries.totalCount).toBe(1);
    expect(summaries.summaries[0]?.representation.kind).toBe('notebook');
    await expect(lims.queryRegistrySummaries({ ids: [] })).resolves.toMatchObject({
      summaries: [],
      totalCount: 0,
    });
    await expect(lims.queryRegistrySummaries({ ids: ['ws1::page-1'] })).resolves.toMatchObject({
      totalCount: 1,
    });
  });

  it('refuses demo seeds instead of loading fixtures', async () => {
    const lims = createHostedLims();
    await expect(lims.seedDemoDataset()).rejects.toBeInstanceOf(HostedCapabilityError);
    await expect(lims.seedMockDemo()).rejects.toBeInstanceOf(HostedCapabilityError);
    await expect(lims.queryEntities()).resolves.toEqual([]);
  });

  it('counts schema-defined kinds while excluding archived registrations', async () => {
    const lims = createHostedLims();
    await lims.registerEntity({
      id: 'hosted-custom',
      kind: 'custom_specimen',
      name: 'Custom specimen',
      fields: {},
    });
    await lims.registerEntity({
      id: 'hosted-archived-custom',
      kind: 'custom_specimen',
      name: 'Archived specimen',
      fields: {},
    });
    await lims.archiveEntity({ id: 'hosted-archived-custom' });

    const counts = await lims.countEntitiesByKind();
    expect(counts.custom_specimen).toBe(1);
    expect(counts.oligo).toBe(0);
  });

  it('clears LIMS entities and mirrored database rows on account switch and sign-out', async () => {
    const db = createHostedMemoryDb();
    let accountId: string | null = 'alice';
    const listeners = new Set<(nextAccountId: string | null) => void>();
    const lims = createHostedLims({
      db,
      getAccountId: () => accountId,
      subscribeAccountChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });

    await lims.registerEntity({
      id: 'alice-strain',
      kind: 'strain',
      name: 'Alice private strain',
      fields: {},
    });
    expect(await lims.queryEntities()).toHaveLength(1);
    expect(await db.select('SELECT id, kind FROM lims_entity')).toEqual([
      { id: 'alice-strain', kind: 'strain' },
    ]);

    accountId = null;
    for (const listener of listeners) listener(null);

    expect(await lims.queryEntities()).toEqual([]);
    expect(await db.select('SELECT id FROM lims_entity')).toEqual([]);

    accountId = 'bob';
    for (const listener of listeners) listener('bob');
    await lims.registerEntity({
      id: 'bob-plasmid',
      kind: 'plasmid',
      name: 'Bob plasmid',
      fields: {},
    });
    expect(await db.select('SELECT id, kind FROM lims_entity')).toEqual([
      { id: 'bob-plasmid', kind: 'plasmid' },
    ]);

    accountId = 'charlie';
    expect(await lims.queryEntities()).toEqual([]);
    expect(await db.select('SELECT id FROM lims_entity')).toEqual([]);
  });
});
