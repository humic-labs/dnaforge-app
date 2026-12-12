import { describe, expect, it, vi } from 'vitest';
import { userMessage } from '@waypoint/user-messages';
import {
  LinkedOligoChangeUnconfirmedError,
  type LinkedOligoContent,
} from '../../shared/primer-artifacts/linked-oligo-change';
import type {
  AcceptedAssemblyOligoUse,
  AcceptedAssemblyOligoUsesReport,
} from './accepted-oligo-uses';
import {
  confirmLinkedOligoArchive,
  confirmLinkedOligoChange,
  createLinkedOligoChangeGuard,
  describeLinkedOligoUses,
  guardLinkedOligoArchive,
  linkedOligoUses,
  type LinkingDesign,
  type LinkedOligoUsesSources,
} from './linked-oligo-uses';

const OLIGO = 'oligo-1';
const CONTENT: LinkedOligoContent = { name: 'P-1', bases: 'ACGTACGT', oligo: null };

function savedLinkDesign(id: string, oligoId = OLIGO): LinkingDesign {
  return {
    id,
    name: `Design ${id}`,
    savedPrimerLinks: [
      {
        primerId: `${id}-f`,
        oligoId,
        catalogNumber: 'P-1',
        oligoName: 'P-1',
        artifactRevision: 1,
        sequenceContentHash: 'sha256:1',
        linkedAtDesignVersion: 1,
        linkedAt: '2026-12-01T00:00:00.000Z',
        via: 'matched-existing',
        linkedSequence: 'ACGTACGT',
        linkedChemistryKey: '',
      },
    ],
  };
}

function acceptedUse(constructId: string): AcceptedAssemblyOligoUse {
  return {
    constructId,
    packageId: `package-${constructId}`,
    packageRoot: `/project/${constructId}`,
    acceptedAssemblyVersionId: `accepted-${constructId}`,
    designId: `design-${constructId}`,
    designName: `Finalized ${constructId}`,
    acceptedAt: '2026-12-01T00:00:00.000Z',
    assemblyMethod: 'gibson',
    isCurrentAccepted: true,
    primers: [],
  };
}

function sources(
  designs: readonly LinkingDesign[],
  report: Partial<AcceptedAssemblyOligoUsesReport> = {}
): LinkedOligoUsesSources & { acceptedUses: ReturnType<typeof vi.fn> } {
  return {
    designs: () => designs,
    acceptedUses: vi.fn(async () => ({
      uses: [],
      unreadable: [],
      listingFailed: false,
      ...report,
    })),
  };
}

describe('linked oligo uses', () => {
  it('lists drafts linked by a saved or unverified link, finalized assemblies and every unchecked source', async () => {
    const uses = await linkedOligoUses(
      { oligoId: OLIGO },
      sources(
        [
          savedLinkDesign('d1'),
          savedLinkDesign('other', 'oligo-2'),
          {
            id: 'd2',
            name: 'Design d2',
            unverifiedSavedPrimerLinks: [
              { primerId: 'p', oligoId: OLIGO, via: 'matched-existing' },
            ],
          },
        ],
        {
          uses: [acceptedUse('c1')],
          unreadable: [{ constructId: 'c2', message: 'unreadable' }],
          listingFailed: true,
        }
      )
    );

    expect(uses.map((use) => use.key)).toEqual([
      'assembly-draft:d1',
      'assembly-draft:d2',
      'finalized-assembly:c1:accepted-c1',
      'finalized-assembly-unreadable:c2',
      'finalized-assemblies-unchecked',
    ]);
  });

  it('names each assembly and counts unreadable ones once', () => {
    const unreadable = (id: string) => ({
      key: `finalized-assembly-unreadable:${id}`,
      kind: 'finalized-assembly-unreadable' as const,
      label: 'a finalized assembly that could not be read',
    });
    expect(
      describeLinkedOligoUses([
        { key: 'assembly-draft:d1', kind: 'assembly-draft', label: 'assembly design “A”' },
        unreadable('c1'),
        unreadable('c2'),
        unreadable('c3'),
      ])
    ).toBe('assembly design “A” and 3 finalized assemblies that could not be read');
    expect(describeLinkedOligoUses([unreadable('c1')])).toBe(
      'a finalized assembly that could not be read'
    );
  });

  it('allows a change that keeps the name, bases and chemistry without looking up uses', async () => {
    const source = sources([savedLinkDesign('d1')]);
    await expect(
      createLinkedOligoChangeGuard(source)({
        oligoId: OLIGO,
        outcome: { kind: 'content', before: CONTENT, after: { ...CONTENT, bases: 'acgtacgt' } },
        acknowledgedLinkedUses: [],
      })
    ).resolves.toBeUndefined();
    expect(source.acceptedUses).not.toHaveBeenCalled();
  });

  it('refuses a linked change until every current use is acknowledged', async () => {
    const guard = createLinkedOligoChangeGuard(
      sources([savedLinkDesign('d1')], { uses: [acceptedUse('c1')] })
    );
    const change = {
      oligoId: OLIGO,
      outcome: {
        kind: 'content' as const,
        before: CONTENT,
        after: { ...CONTENT, bases: 'ACGTACGA' },
      },
    };

    const refused = guard({ ...change, acknowledgedLinkedUses: ['assembly-draft:d1'] });
    await expect(refused).rejects.toBeInstanceOf(LinkedOligoChangeUnconfirmedError);
    await expect(refused).rejects.toMatchObject({
      uses: [
        expect.objectContaining({ key: 'assembly-draft:d1' }),
        expect.objectContaining({ key: 'finalized-assembly:c1:accepted-c1' }),
      ],
    });
    await expect(
      guard({
        ...change,
        acknowledgedLinkedUses: ['assembly-draft:d1', 'finalized-assembly:c1:accepted-c1'],
      })
    ).resolves.toBeUndefined();
  });

  it('refuses removing an oligo whose finalized assemblies could not be checked', async () => {
    await expect(
      createLinkedOligoChangeGuard(sources([], { listingFailed: true }))({
        oligoId: OLIGO,
        outcome: { kind: 'removed' },
        acknowledgedLinkedUses: [],
      })
    ).rejects.toBeInstanceOf(LinkedOligoChangeUnconfirmedError);
  });

  it('asks only when the oligo is linked and returns the acknowledged keys or a cancel', async () => {
    const confirm = vi.fn(async () => true);
    const input = {
      oligoId: OLIGO,
      oligoLabel: 'P-1',
      outcome: { kind: 'removed' as const },
    };

    await expect(confirmLinkedOligoChange(input, sources([]), confirm)).resolves.toEqual([]);
    expect(confirm).not.toHaveBeenCalled();

    await expect(
      confirmLinkedOligoChange(input, sources([savedLinkDesign('d1')]), confirm)
    ).resolves.toEqual(['assembly-draft:d1']);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: userMessage('dialog.remove-a-linked-oligo'),
        tone: 'danger',
      })
    );

    confirm.mockResolvedValueOnce(false);
    await expect(
      confirmLinkedOligoChange(input, sources([savedLinkDesign('d1')]), confirm)
    ).resolves.toBeNull();
  });

  it('checks Registry archive only for oligo records', async () => {
    const source = sources([savedLinkDesign('d1')]);
    const confirm = vi.fn(async () => false);

    await expect(
      confirmLinkedOligoArchive({ id: OLIGO, kind: 'strain', name: 'S-1' }, source, confirm)
    ).resolves.toBe(true);
    await expect(
      guardLinkedOligoArchive({ id: OLIGO, kind: 'strain', name: 'S-1' }, [], source)
    ).resolves.toBeUndefined();
    expect(source.acceptedUses).not.toHaveBeenCalled();

    await expect(
      confirmLinkedOligoArchive({ id: OLIGO, kind: 'oligo', name: 'P-1' }, source, confirm)
    ).resolves.toBe(false);
    await expect(
      guardLinkedOligoArchive({ id: OLIGO, kind: 'oligo', name: 'P-1' }, [], source)
    ).rejects.toBeInstanceOf(LinkedOligoChangeUnconfirmedError);
    await expect(
      guardLinkedOligoArchive(
        { id: OLIGO, kind: 'oligo', name: 'P-1' },
        ['assembly-draft:d1'],
        source
      )
    ).resolves.toBeUndefined();
  });
});
