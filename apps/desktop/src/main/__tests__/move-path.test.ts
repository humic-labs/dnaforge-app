import { basename, join, resolve } from 'path';

import { describe, expect, it } from 'vitest';

import { planMoveIntoDirectory } from '../move-path';

describe('planMoveIntoDirectory', () => {
  it('computes the destination as <destDir>/<basename(source)> for a valid move', () => {
    expect(planMoveIntoDirectory('/ws/a/notes.txt', '/ws/b')).toEqual({
      ok: true,
      destPath: join(resolve('/ws/b'), basename(resolve('/ws/a/notes.txt'))),
    });
  });
});
