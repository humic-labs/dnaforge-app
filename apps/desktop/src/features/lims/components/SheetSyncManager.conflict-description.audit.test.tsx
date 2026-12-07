import { mocks, connection, open } from './SheetSyncManager.test-harness';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SheetSyncManagerButton } from './SheetSyncManager';

afterEach(cleanup);
it.each(['missing-target', 'archived-target', 'entity-kind-changed', 'missing-target-version'])(
  'does not describe %s as edits in both places',
  async (reason) => {
    mocks.views = [{
      kind: 'ready', workspaceRoot: '/project', connectionId: connection.id,
      provider: 'local-excel', sourcePath: '/master.xlsx', sheetName: 'Primers',
      summary: { created: 0, updated: 0, unchanged: 0, conflicts: [{ key: 'row-001', reason }], localEdits: [], missingRows: [] },
    }];
    render(<SheetSyncManagerButton />);
    await open();
    expect(screen.queryByText(/changed in both places/)).toBeNull();
  }
);
