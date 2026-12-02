import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBrowserMockKeyring } from './browser-mock-keyring';

afterEach(() => vi.unstubAllGlobals());

describe('development browser keyring', () => {
  it('discards only legacy mock entries without reading or writing stored values', async () => {
    const legacy = [
      'dnaforge-browser-mock-keyring:demo:first',
      'dnaforge-browser-mock-keyring:demo:second',
    ];
    const unrelated = [
      ['application:colour', 'blue'],
      ['dnaforge-browser-mock-keyring:metadata', 'keep'],
      ['dnaforge-browser-mock-keyring-other:demo:first', 'keep'],
    ] as const;
    const items = new Map<string, string>(unrelated);
    for (const key of legacy) items.set(key, 'dummy legacy value');
    const storage = {
      get length() {
        return items.size;
      },
      key: (index: number) => [...items.keys()][index] ?? null,
      removeItem: (key: string) => items.delete(key),
      getItem: vi.fn(),
      setItem: vi.fn(),
      clear: vi.fn(),
    };
    vi.stubGlobal('localStorage', storage);

    const first = createBrowserMockKeyring();
    expect(await first.getPassword('demo', 'first')).toBeNull();
    await first.setPassword('demo', 'first', 'dummy replacement');
    expect(await first.getPassword('demo', 'first')).toBe('dummy replacement');

    const next = createBrowserMockKeyring();
    expect(await next.hasPassword('demo', 'first')).toBe(false);
    expect(await next.getPassword('demo', 'first')).toBeNull();
    await first.deletePassword('demo', 'first');
    expect([...items]).toEqual(unrelated);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.clear).not.toHaveBeenCalled();
  });

  it('isolates service and name pairs when persistent storage is restricted', async () => {
    vi.stubGlobal('localStorage', {
      get length() {
        throw new DOMException('Fixture denies storage', 'SecurityError');
      },
    });
    const keyring = createBrowserMockKeyring();
    await keyring.setPassword('demo:a', 'b', 'dummy one');
    await keyring.setPassword('demo', 'a:b', 'dummy two');
    await keyring.setPassword('demo', 'a:b', '');
    expect(await keyring.getPassword('demo:a', 'b')).toBe('dummy one');
    expect(await keyring.hasPassword('demo', 'a:b')).toBe(true);
    expect(await keyring.getPassword('demo', 'a:b')).toBe('');
    await keyring.deletePassword('demo:a', 'b');
    expect(await keyring.getPassword('demo:a', 'b')).toBeNull();
    expect(await keyring.hasPassword('demo', 'a:b')).toBe(true);
  });
});
