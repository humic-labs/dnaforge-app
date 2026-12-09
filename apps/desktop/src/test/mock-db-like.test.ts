import { describe, expect, it } from 'vitest';

import { browserMockBridge } from '../platform/browser-mock';
import { seedMockData } from './platform-mocks';

describe('browser SQL file path matching', () => {
  it.each([
    ['%/pUC19.gb', ['/ws/sequences/pUC19.gb', '/ws/Reference chips'], ['/ws/sequences/pUC19.gb']],
    ['%/E1010m_CD.gb', ['E1010m_CD.gb', '/kit/E1010mXCD.gb'], ['/kit/E1010mXCD.gb']],
    ['%/E1010m\\_CD.gb', ['/kit/E1010m_CD.gb', '/kit/E1010mXCD.gb'], ['/kit/E1010m_CD.gb']],
    ['%/a.b.gb', ['/ws/a.b.gb', '/ws/axbxgb'], ['/ws/a.b.gb']],
    ['%/pUC19.gb', ['/pUC19.gb'], ['/pUC19.gb']],
  ] as const)('matches %s against %j', async (pattern, paths, expected) => {
    seedMockData('catalog_entity_files', paths.map((path) => ({ path })));
    const rows = await browserMockBridge.db.select<{ path: string }[]>(
      `SELECT path FROM catalog_entity_files WHERE path LIKE ? ESCAPE '\\'`,
      [pattern]
    );
    expect(rows.map((row) => row.path)).toEqual(expected);
  });
});
