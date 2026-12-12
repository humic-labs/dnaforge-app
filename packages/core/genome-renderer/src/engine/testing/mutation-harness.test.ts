import { expect, it } from 'vitest';
import { applyMutation } from './mutation-harness';

it('a source substitution changes exactly one site', () => {
  const mutation = { before: '+= 1', after: '-= 1' };
  expect(applyMutation('count += 1', mutation)).toBe('count -= 1');
  expect(() => applyMutation('unchanged', mutation)).toThrow('Expected one source mutation site');
  expect(() => applyMutation('x += 1; y += 1;', mutation)).toThrow(
    'Expected one source mutation site'
  );
});

it('the same expression can be changed independently in each method', () => {
  const source = 'class Worker { first() { return 1; } last() { return 1; } }';
  const mutation = { before: 'return 1', after: 'return 2', method: 'last' };
  expect(applyMutation(source, mutation)).toBe(
    'class Worker { first() { return 1; } last() { return 2; } }'
  );
  expect(() => applyMutation(source, { ...mutation, method: 'missing' })).toThrow(
    'Expected one method'
  );
});
