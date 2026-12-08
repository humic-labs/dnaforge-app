// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceSyncBundle } from '@waypoint/share-bundle';
import {
  selectBundleDesignIds,
  selectBundleNotebookIds,
  type BundleMetadataParseError,
} from './bundle-selection';
import { REPLACEMENT_ARCHIVED_PROJECTION_TABLES } from './replacement-migration';

describe('workspace-sync domain hardening', () => {
  it('keeps REPLACEMENT_ARCHIVED_PROJECTION_TABLES deduplicated', () => {
    expect(REPLACEMENT_ARCHIVED_PROJECTION_TABLES.has('workspace_sync_merge_conflicts')).toBe(true);
    expect(REPLACEMENT_ARCHIVED_PROJECTION_TABLES.size).toBe(9);
  });

  it('logs and reports corrupt notebook and design metadata in bundles instead of swallowing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parseErrors: BundleMetadataParseError[] = [];
    const bundle = {
      schemaVersion: 3,
      capturedAt: '2026-09-01T00:00:00.000Z',
      workspace: { id: 'ws-1', name: 'Test' },
      files: [
        {
          id: '1',
          relativePath: 'Broken/.forge/notebook.json',
          name: 'notebook.json',
          kind: 'notebook',
          contentType: 'application/json',
          sizeBytes: 3,
          sha256: 'a'.repeat(64),
          content: '{bad',
        },
        {
          id: '2',
          relativePath: 'Good/.forge/notebook.json',
          name: 'notebook.json',
          kind: 'notebook',
          contentType: 'application/json',
          sizeBytes: 12,
          sha256: 'b'.repeat(64),
          content: JSON.stringify({ id: 'nb-good' }),
        },
        {
          id: '3',
          relativePath: 'Broken.wpdesign.json',
          name: 'Broken.wpdesign.json',
          kind: 'assembly-design',
          contentType: 'application/json',
          sizeBytes: 3,
          sha256: 'c'.repeat(64),
          content: '{bad',
        },
      ],
    } as unknown as WorkspaceSyncBundle;

    try {
      expect(selectBundleNotebookIds(bundle, (error) => parseErrors.push(error))).toEqual([
        'nb-good',
      ]);
      expect(selectBundleDesignIds(bundle, (error) => parseErrors.push(error))).toEqual([]);
      expect(parseErrors).toHaveLength(2);
      expect(parseErrors[0]).toMatchObject({
        kind: 'notebook',
        relativePath: 'Broken/.forge/notebook.json',
      });
      expect(parseErrors[1]).toMatchObject({
        kind: 'design',
        relativePath: 'Broken.wpdesign.json',
      });
      expect(warnSpy).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
