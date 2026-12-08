export function desktopUnavailable(message: string): never {
  throw new Error(message);
}

export function unavailableAsync(message: string): () => Promise<never> {
  return async () => desktopUnavailable(message);
}

export function createUnavailablePort<T extends object>(
  message: string,
  overrides: Partial<T> = {}
): T {
  return new Proxy(overrides as Record<PropertyKey, unknown>, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return unavailableAsync(`${message} (${String(prop)})`);
    },
  }) as T;
}
