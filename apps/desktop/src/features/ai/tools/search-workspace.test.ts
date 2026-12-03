import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import rendererToolManifest from '../../../../../../packages/core/agent-tools/renderer-tool-manifest.json';

const native = vi.hoisted(() => ({
  select: vi.fn(),
  folders: [{ name: 'Admitted', path: '/ws/admitted', addedAt: 0 }],
}));
vi.mock('../../../platform', () => ({ platform: () => ({ db: { select: native.select } }) }));
vi.mock('../../../stores/workspaceStore', () => ({
  useWorkspaceStore: { getState: () => ({ folders: native.folders }) },
}));
vi.mock('../../design/public/store', () => ({
  useDesignStore: { getState: () => ({ designs: {} }) },
}));

import { createSearchWorkspaceTool, searchWorkspaceSchema } from './search-workspace';
import { searchWorkspaceOutputSchema } from './native-workflow-output-schemas';

const options = { toolCallId: 'workspace-search', messages: [] };
const execute = (input: unknown) =>
  createSearchWorkspaceTool([{ name: 'Admitted', path: '/ws/admitted', addedAt: 0 }]).execute!(
    searchWorkspaceSchema.parse(input),
    options
  );

beforeEach(() => {
  native.select
    .mockReset()
    .mockImplementation(async (sql: string) =>
      sql.includes('AS match_count') ? [{ match_count: 0 }] : []
    );
  native.folders = [{ name: 'Admitted', path: '/ws/admitted', addedAt: 0 }];
});

describe('search_workspace adapter', () => {
  it('uses the current admitted mounted roots and returns explicit read-only outcomes', async () => {
    native.folders.push({ name: 'Other', path: '/ws/other', addedAt: 0 });
    expect(await execute({ query: 'sample' })).toMatchObject({
      ok: true,
      results: [],
      projects: [{ name: 'Admitted', root: '/ws/admitted' }],
    });
    expect(native.select.mock.calls.flatMap(([, params]) => params ?? [])).not.toContain(
      '/ws/other'
    );
    expect(await execute({ query: 'sample', project: 'Other' })).toMatchObject({
      ok: false,
      code: 'SEARCH_PROJECT_UNAVAILABLE',
      stateChanged: false,
    });
  });

  it('returns catalog hits with icon and type metadata in the advertised output contract', async () => {
    native.select.mockImplementation(async (sql: string) => {
      if (sql.includes('AS match_count')) return [{ match_count: 1 }];
      if (!sql.includes('FROM catalog_entities e')) return [];
      return [
        {
          entity_id: 'sequence-one',
          entity_type: 'sequence',
          name: 'Sample plasmid',
          file_kind: 'genbank',
          storage_type: 'file',
          metadata: JSON.stringify({ classificationDecision: { molecule: 'dna' } }),
          workspace_root: '/ws/admitted',
          workspace_name: 'Admitted',
          updated_at: 1,
          icon_kind: 'sequence',
          icon_path: 'sequences/sample.gb',
        },
      ];
    });
    const output = await execute({ query: 'sample' });
    expect(output).toEqual({
      ok: true,
      query: 'sample',
      projects: [{ name: 'Admitted', root: '/ws/admitted' }],
      results: [
        {
          entityId: 'sequence-one',
          entityType: 'sequence',
          name: 'Sample plasmid',
          workspaceRoot: '/ws/admitted',
          workspaceName: 'Admitted',
        },
      ],
      nextCursor: null,
    });
    expect(searchWorkspaceOutputSchema.safeParse(output).success).toBe(true);
    const advertised = rendererToolManifest.tools.find((tool) => tool.name === 'search_workspace');
    const validate = new AjvJsonSchemaValidator().getValidator(advertised!.outputSchema);
    expect(validate({ ok: true, result: output })).toMatchObject({ valid: true });
  });

  it('does not retain access to a project closed after tool construction', async () => {
    const tool = createSearchWorkspaceTool(native.folders);
    native.folders = [];
    expect(
      await tool.execute!(searchWorkspaceSchema.parse({ query: 'sample' }), options)
    ).toMatchObject({ ok: true, projects: [], results: [] });
    expect(native.select).not.toHaveBeenCalled();
  });
});
