import type { PlatformBridge } from './types';

const legacyPrefix = 'dnaforge-browser-mock-keyring:';

function retireLegacyEntries(): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;

    const legacyKeys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(legacyPrefix) && key.includes(':', legacyPrefix.length)) {
        legacyKeys.push(key);
      }
    }
    for (const key of legacyKeys) storage.removeItem(key);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
  }
}

export function createBrowserMockKeyring(): PlatformBridge['keyring'] {
  retireLegacyEntries();
  const passwords = new Map<string, string>();
  const key = (service: string, name: string) => JSON.stringify([service, name]);

  return {
    hasPassword: async (service, name) => passwords.has(key(service, name)),
    getPassword: async (service, name) => passwords.get(key(service, name)) ?? null,
    setPassword: async (service, name, password) => {
      passwords.set(key(service, name), password);
    },
    deletePassword: async (service, name) => {
      passwords.delete(key(service, name));
    },
  };
}
