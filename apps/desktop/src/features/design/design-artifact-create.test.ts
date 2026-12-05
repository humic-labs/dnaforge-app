// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { realAssemblyGibsonPcrPcr } from '../../test/scenarios/assembly-real-pipeline';
import { designRecordedInArtifact } from './design-artifact-create';
import {
  hasPendingDesignArtifactMirror,
  startDesignArtifactMirroring,
  stopDesignArtifactMirroring,
} from './design-artifact-mirror';
import {
  confirmDesignArtifactPublication,
  designContentIdentity,
  useDesignRecoveryStore,
} from './design-recovery';
import { useDesignStore } from './store';

const h = vi.hoisted(() => ({
  writeDesignArtifactSnapshot: vi.fn(() =>
    Promise.resolve({ path: '/workspace/draft.wpdesign.json' })
  ),
}));

vi.mock('../../db/workspace-artifacts', () => ({
  writeDesignArtifactSnapshot: h.writeDesignArtifactSnapshot,
}));
vi.mock('../../db/sequence-package-working-copy-storage', () => ({
  writePackageAssemblyWorkingCopySnapshot: () => Promise.resolve(null),
}));

function injectedDesign() {
  const scenario = realAssemblyGibsonPcrPcr();
  const original = Object.values(scenario.designs.designs)[0];
  if (!original) throw new Error('missing design');
  return {
    ...original,
    name: `${original.name} mirror settled`,
    regions: original.regions.map((region) => ({
      ...region,
      sourceSequenceId: 'puc19-doc',
    })),
  };
}

describe('design artifact create', () => {
  afterEach(() => {
    stopDesignArtifactMirroring();
    vi.useRealTimers();
    useDesignStore.setState({ designs: {}, activeDesignId: null });
    useDesignRecoveryStore.setState({ records: {} });
    localStorage.clear();
    h.writeDesignArtifactSnapshot.mockClear();
  });

  it('returns the requested design when the store has none with that id', () => {
    const requested = injectedDesign();
    expect(designRecordedInArtifact(requested, undefined)).toBe(requested);
    expect(designRecordedInArtifact(requested, { ...requested, id: 'other' })).toBe(requested);
  });

  it('records the hydrated design so the mirror does not rewrite the new artifact', async () => {
    vi.useFakeTimers();
    startDesignArtifactMirroring();
    const requested = injectedDesign();
    useDesignStore.getState().upsertDesignFromArtifact(requested);
    const recorded = useDesignStore.getState().designs[requested.id];

    expect(designContentIdentity(recorded)).not.toBe(designContentIdentity(requested));
    expect(designContentIdentity(designRecordedInArtifact(requested, recorded))).toBe(
      designContentIdentity(recorded)
    );

    confirmDesignArtifactPublication(designRecordedInArtifact(requested, recorded));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(h.writeDesignArtifactSnapshot).not.toHaveBeenCalled();
    expect(hasPendingDesignArtifactMirror([requested.id])).toBe(false);
  });

  it('rewrites the artifact when publication records the unhydrated request', async () => {
    vi.useFakeTimers();
    startDesignArtifactMirroring();
    const requested = injectedDesign();
    useDesignStore.getState().upsertDesignFromArtifact(requested);

    confirmDesignArtifactPublication(requested);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(h.writeDesignArtifactSnapshot).toHaveBeenCalled();
  });
});
