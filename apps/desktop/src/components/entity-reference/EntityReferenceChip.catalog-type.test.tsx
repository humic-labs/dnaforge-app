import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedProjectResourceReference } from '../../shared/project-resource-reference';

const resolveProjectResourceReference = vi.hoisted(() =>
  vi.fn<(href: string) => Promise<ResolvedProjectResourceReference>>()
);
vi.mock('../../platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../platform')>()),
  platform: () => ({ fs: { resolveProjectResourceReference } }),
}));

import { EntityReferenceChip } from './EntityReferenceChip';
import { ReferenceChip } from '../chat/ReferenceChip';
import { savedReferencePresentation } from './saved-reference-presentation';
import { catalogReferenceType, workspaceResourceHref } from './useCatalogResourceType';
import { prepareEntityReferenceRow } from '../../shared/entity-reference-ipc';

const locator = 'git://Experiment/views/Whole-genome pileup.dnaforge-track-view.json';
const workspaceHref =
  'dnaforge-chat://workspace/Experiment/views/Whole-genome%20pileup.dnaforge-track-view.json';
const viewPath = '/projects/Experiment/views/Whole-genome pileup.dnaforge-track-view.json';

function catalogResource(entityType: string): ResolvedProjectResourceReference {
  return {
    reference: { kind: 'entity', projectId: 'ws1', entityId: 'track-view-1' },
    workspaceRoot: '/projects/Experiment',
    path: viewPath,
    entityType,
    iconContext: { kind: entityType, path: viewPath },
    label: 'Whole-genome pileup',
  };
}

function savedFileReference() {
  return prepareEntityReferenceRow({
    entityType: 'file',
    displayLabel: 'Saved pileup reference',
    locator,
    source: 'ai',
    workspaceScope: 'folders:["/projects/Experiment"]',
    workspaceRootPath: '/projects/Experiment',
  });
}

afterEach(() => {
  resolveProjectResourceReference.mockReset();
});

describe('catalog type for generic references', () => {
  it.each([
    ['file', 'track-view', 'track-view'],
    ['text', 'track-view', 'track-view'],
    ['file', 'sequence', 'sequence'],
    ['file', 'file', 'file'],
    ['file', 'directory', 'file'],
    ['text', null, 'text'],
    ['sequence', 'track-view', 'sequence'],
    ['record', 'track-view', 'record'],
  ])(
    'presents a declared %s reference with catalog type %s as %s',
    (declared, catalog, expected) => {
      expect(catalogReferenceType(declared, catalog)).toBe(expected);
    }
  );

  it('derives the workspace resource address from a saved workspace locator', () => {
    expect(workspaceResourceHref(locator)).toBe(workspaceHref);
    expect(
      workspaceResourceHref({
        root: 'Experiment',
        segments: ['views', 'Whole-genome pileup.dnaforge-track-view.json'],
      })
    ).toBe(workspaceHref);
    expect(workspaceResourceHref('entity://file/abc')).toBeNull();
    expect(workspaceResourceHref('git://Experiment/')).toBeNull();
  });

  it('asks the catalog only for saved generic file references with a workspace locator', () => {
    const reference = savedFileReference();
    expect(savedReferencePresentation(reference, null)).toEqual({
      entityType: 'file',
      resourceLookup: workspaceHref,
    });
    expect(
      savedReferencePresentation({ ...reference, locator: 'https://example.com/a.json' }, null)
    ).toEqual({ entityType: 'file' });
  });
});

describe('saved Track View references', () => {
  it('present a durable file reference as the Track View the catalog owns and open it unchanged', async () => {
    resolveProjectResourceReference.mockResolvedValue(catalogResource('track-view'));
    const reference = savedFileReference();
    const open = vi.fn();
    render(<ReferenceChip reference={reference} onClick={open} inline />);
    const chip = screen.getByTestId(`ref-chip-${reference.id}`);
    expect(chip).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(chip).not.toHaveAttribute('aria-busy'));
    expect(resolveProjectResourceReference).toHaveBeenCalledWith(workspaceHref);
    expect(chip).toHaveAttribute('data-entity-type', 'track-view');
    expect(chip.querySelector('[data-icon="saved-track-views"]')).not.toBeNull();
    expect(chip).toHaveAccessibleName('Saved pileup reference, Track view');
    fireEvent.click(chip);
    expect(open).toHaveBeenCalledWith(reference);
    expect(open.mock.calls[0][0].entity_type).toBe('file');
  });

  it('presents a legacy workspace link to a saved Track View with its catalog identity', async () => {
    resolveProjectResourceReference.mockResolvedValue(catalogResource('track-view'));
    render(
      <EntityReferenceChip
        entityType="text"
        resourceLookup={workspaceHref}
        label="Whole-genome pileup"
        onReveal={vi.fn()}
      />
    );
    const chip = screen.getByTestId('entity-reference-chip');
    await waitFor(() => expect(chip).toHaveAttribute('data-entity-type', 'track-view'));
    expect(chip).not.toHaveAttribute('aria-busy');
    expect(chip.querySelector('[data-icon="saved-track-views"]')).not.toBeNull();
    expect(chip).toHaveAccessibleName('Whole-genome pileup, Track view');
  });

  it.each([
    ['a plain catalog file', () => Promise.resolve(catalogResource('file'))],
    ['an unresolved target', () => Promise.reject(new Error('missing'))],
  ])('keeps a Track view lookalike a file for %s', async (_case, resolve) => {
    resolveProjectResourceReference.mockImplementation(resolve);
    const reference = savedFileReference();
    render(<ReferenceChip reference={reference} onClick={vi.fn()} inline />);
    const chip = screen.getByTestId(`ref-chip-${reference.id}`);
    await waitFor(() => expect(chip).not.toHaveAttribute('aria-busy'));
    expect(chip).toHaveAttribute('data-entity-type', 'file');
    expect(chip.querySelector('[data-icon="saved-track-views"]')).toBeNull();
    expect(chip).toHaveAccessibleName('Saved pileup reference, File');
  });

  it('keeps a chip actionable while its catalog type is still resolving', () => {
    resolveProjectResourceReference.mockReturnValue(new Promise(() => {}));
    const open = vi.fn();
    render(
      <EntityReferenceChip
        entityType="file"
        resourceLookup={workspaceHref}
        label="Whole-genome pileup"
        onOpen={open}
      />
    );
    const chip = screen.getByTestId('entity-reference-chip');
    expect(chip).toHaveAttribute('aria-busy', 'true');
    expect(chip).toHaveAttribute('data-entity-type', 'file');
    fireEvent.click(chip);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does not consult the catalog for a reference with a specific declared type', () => {
    render(
      <EntityReferenceChip
        entityType="sequence"
        resourceLookup={workspaceHref}
        label="pUC19"
        onOpen={vi.fn()}
      />
    );
    expect(resolveProjectResourceReference).not.toHaveBeenCalled();
    expect(screen.getByTestId('entity-reference-chip')).not.toHaveAttribute('aria-busy');
  });
});
