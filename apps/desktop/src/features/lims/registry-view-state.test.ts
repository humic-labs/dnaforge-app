import { describe, expect, it } from 'vitest';
import { createBrowserMockLimsBridge } from '../../platform/browser-mock-lims';
import {
  initialRegistryViewState,
  registryViewReducer,
  type RegistryViewEvent,
} from './registry-view-state';

const expand = { type: 'expand', rect: null, morph: true } as const;
const collapse = { type: 'collapse', morph: true } as const;

describe('Registry view transitions', () => {
  it('accepts animation callbacks only in their originating phase and cycle', () => {
    const mounting = registryViewReducer(initialRegistryViewState, expand);
    const expanding = registryViewReducer(mounting, { type: 'frame', cycle: mounting.cycle });
    const open = registryViewReducer(expanding, { type: 'morphFinished', cycle: expanding.cycle });
    const closing = registryViewReducer(open, collapse);
    const compact = registryViewReducer(closing, { type: 'exitFinished', cycle: closing.cycle });
    const phases = [compact, mounting, expanding, open, closing];
    const expected = {
      frame: ['compact', 'expanding', 'expanding', 'open', 'closing'],
      morphFinished: ['compact', 'mounting', 'open', 'open', 'closing'],
      exitFinished: ['compact', 'mounting', 'expanding', 'open', 'compact'],
    } as const;

    for (const type of ['frame', 'morphFinished', 'exitFinished'] as const) {
      expect(
        phases.map((state) => registryViewReducer(state, { type, cycle: state.cycle }).phase)
      ).toEqual(expected[type]);
      for (const state of phases) {
        expect(registryViewReducer(state, { type, cycle: state.cycle - 1 })).toEqual(state);
      }
    }
    const reopened = registryViewReducer(closing, expand);
    expect(reopened.cycle).not.toBe(closing.cycle);
    expect(registryViewReducer(reopened, { type: 'exitFinished', cycle: closing.cycle })).toEqual(
      reopened
    );
  });

  it('keeps ordinary selections and releases exact-record constraints when closing', async () => {
    const bridge = createBrowserMockLimsBridge(async () => []);
    const entity = await bridge.registerEntity({
      kind: 'strain',
      name: 'Selected strain',
      fields: {},
    });
    const preview = await bridge.getRegistryPreview({ entityId: entity.id });
    if (!preview) throw new Error('Missing registered strain');
    const mounting = registryViewReducer(initialRegistryViewState, { ...expand, morph: false });
    const open = registryViewReducer(mounting, { type: 'frame', cycle: mounting.cycle });
    expect(open.phase).toBe('open');

    const linked = registryViewReducer(open, { type: 'reveal', preview });
    const row = registryViewReducer(linked, { type: 'releaseReveal' });
    expect(linked.selection).toEqual({ kind: 'linked', preview });
    expect(row.selection).toEqual({ kind: 'row', preview });
    expect(registryViewReducer(linked, collapse).selection).toBeNull();
    const closing = registryViewReducer(row, collapse);
    expect(closing.selection).toEqual(row.selection);
    const updated = { ...preview, entity: { ...preview.entity, name: 'Renamed strain' } };
    expect(
      registryViewReducer(closing, {
        type: 'refresh',
        entityId: entity.id,
        preview: updated,
      }).selection
    ).toEqual({ kind: 'row', preview: updated });

    for (const state of [initialRegistryViewState, registryViewReducer(open, collapse)]) {
      for (const type of ['reveal', 'selectRow'] as const) {
        expect(registryViewReducer(state, { type, preview })).toEqual(state);
      }
    }
    for (const event of [
      { type: 'exclude', entityId: 'another-strain' },
      { type: 'refresh', entityId: 'another-strain', preview: null },
      { type: 'selectRow', preview },
    ] satisfies RegistryViewEvent[]) {
      expect(registryViewReducer(linked, event)).toEqual(linked);
    }
    for (const event of [
      { type: 'exclude', entityId: entity.id },
      { type: 'refresh', entityId: entity.id, preview: null },
      { type: 'dismiss' },
    ] satisfies RegistryViewEvent[]) {
      expect(registryViewReducer(linked, event).selection).toBeNull();
    }
  });
});
