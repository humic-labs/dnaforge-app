import { test, expect, ensureWorkspaceSelected } from './base-fixtures';

const BIOLOGICAL_SEQ = 'ATGCGATCGATCGATCGATC';
const GAPPED_REF = 'ATG-CGA-TCGA-TCGA-TCGA-TCG';
const ALIGNED_QUERY = 'ATG-CGA-TCGA-TCGA-TCGA-TCG';

test.describe('Stale alignment coordinate mismatch @evidence', () => {
  test('viewer does not crash when gapped sequence has more non-gap chars than biological', async ({
    desktopPage,
  }) => {
    await ensureWorkspaceSelected(desktopPage);

    const consoleWarnings: string[] = [];
    desktopPage.on('console', (msg) => {
      if (msg.type() === 'warning' && msg.text().includes('[coordinateSpace]')) {
        consoleWarnings.push(msg.text());
      }
    });

    const pageErrors: string[] = [];
    desktopPage.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    const injected = await desktopPage.evaluate(
      ({ bioSeq, gappedRef, alignedQuery }) => {
        const w = window as Record<string, unknown>;
        const store = (w.__storeRefs as Record<string, unknown>)?.verificationStore as
          | {
              setState: (fn: (state: unknown) => unknown) => void;
              getState: () => Record<string, unknown>;
            }
          | undefined;

        if (!store) {
          return { injected: false, reason: 'store not found' };
        }

        const refPath = '/mock/test/mismatch-ref.gb';
        const sessionId = 'mismatch-session';
        const trackId = 'mismatch-track';
        const now = new Date().toISOString();

        store.setState((prev: Record<string, unknown>) => ({
          ...prev,
          verificationState: {
            ...(prev.verificationState as Record<string, unknown>),
            [refPath]: {
              referencePath: refPath,
              activeSessionId: sessionId,
              sessions: [
                {
                  id: sessionId,
                  name: 'Mismatch Test',
                  createdAt: now,
                  mode: 'one-per-clone',
                  tracks: [
                    {
                      id: trackId,
                      queryPath: '/mock/test/clone.ab1',
                      label: 'clone1',
                      alignment: {
                        alignedReference: gappedRef,
                        alignedQuery: alignedQuery,
                        identity: 95.0,
                        coverageStart: 1,
                        coverageEnd: bioSeq.length,
                        algorithm: 'minimap2',
                      },
                      mutations: [
                        {
                          id: 'snv-1',
                          position: 4,
                          type: 'substitution',
                          referenceBase: 'C',
                          alternateBase: 'T',
                          length: 1,
                        },
                      ],
                      status: 'variants',
                      alignedAt: now,
                      checkedMutations: [],
                    },
                  ],
                },
              ],
            },
          },
          alignmentPanelOpen: new Set([
            ...((prev.alignmentPanelOpen as Set<string>) ?? new Set()),
            refPath,
          ]),
        }));

        return { injected: true, refPath };
      },
      { bioSeq: BIOLOGICAL_SEQ, gappedRef: GAPPED_REF, alignedQuery: ALIGNED_QUERY }
    );

    const injectedOk = Boolean(injected && (injected as { injected: boolean }).injected);
    test.skip(!injectedOk, 'Could not inject store state — __storeRefs not available');

    // window: wait for React to re-render with the injected state.
    await desktopPage.waitForTimeout(2000);

    const coordSpaceCrash = pageErrors.filter((e) => e.includes('Gapped sequence has'));
    expect(coordSpaceCrash).toHaveLength(0);

    const appStillAlive = await desktopPage.locator('body').isVisible();
    expect(appStillAlive).toBe(true);

    const errorOverlay = desktopPage.locator('text=Sequence viewer encountered an error');
    const hasErrorOverlay = await errorOverlay.isVisible().catch(() => false);
    expect(hasErrorOverlay).toBe(false);

    if (consoleWarnings.length > 0) {
      expect(consoleWarnings[0]).toContain('falling back to biological mode');
    }
  });

  test('viewer renders normally when gapped sequence matches biological', async ({
    desktopPage,
  }) => {
    await ensureWorkspaceSelected(desktopPage);

    const pageErrors: string[] = [];
    desktopPage.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    const matchingBio = 'ATGCGATCGATCGATCGATC';
    const matchingGapped = 'ATG-CGATCGATC-GATCGATC';

    await desktopPage.evaluate(
      ({ bioSeq, gappedRef }) => {
        const w = window as Record<string, unknown>;
        const store = (w.__storeRefs as Record<string, unknown>)?.verificationStore as
          | {
              setState: (fn: (state: unknown) => unknown) => void;
              getState: () => Record<string, unknown>;
            }
          | undefined;

        if (!store) return;

        const refPath = '/mock/test/matching-ref.gb';
        const sessionId = 'matching-session';
        const now = new Date().toISOString();

        store.setState((prev: Record<string, unknown>) => ({
          ...prev,
          verificationState: {
            ...(prev.verificationState as Record<string, unknown>),
            [refPath]: {
              referencePath: refPath,
              activeSessionId: sessionId,
              sessions: [
                {
                  id: sessionId,
                  name: 'Matching Test',
                  createdAt: now,
                  mode: 'one-per-clone',
                  tracks: [
                    {
                      id: 'matching-track',
                      queryPath: '/mock/test/clone.ab1',
                      label: 'clone1',
                      alignment: {
                        alignedReference: gappedRef,
                        alignedQuery: gappedRef,
                        identity: 100.0,
                        coverageStart: 1,
                        coverageEnd: bioSeq.length,
                        algorithm: 'minimap2',
                      },
                      mutations: [],
                      status: 'perfect',
                      alignedAt: now,
                      checkedMutations: [],
                    },
                  ],
                },
              ],
            },
          },
          alignmentPanelOpen: new Set([
            ...((prev.alignmentPanelOpen as Set<string>) ?? new Set()),
            refPath,
          ]),
        }));
      },
      { bioSeq: matchingBio, gappedRef: matchingGapped }
    );

    // window: wait for React to re-render with the injected state.
    await desktopPage.waitForTimeout(2000);

    const coordSpaceCrash = pageErrors.filter((e) => e.includes('Gapped sequence has'));
    expect(coordSpaceCrash).toHaveLength(0);

    const appStillAlive = await desktopPage.locator('body').isVisible();
    expect(appStillAlive).toBe(true);
  });
});
