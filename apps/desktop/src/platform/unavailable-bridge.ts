export function desktopUnavailable(message: string): never {
  throw new Error(message);
}

export function unavailableAsync(message: string): () => Promise<never> {
  return async () => desktopUnavailable(message);
}

// A runtime without the port never emits its events, so an event subscription
// (onSomething) returns a no-op unsubscribe. Every other method rejects.
const EVENT_SUBSCRIPTION = /^on[A-Z]/;
const unsubscribed = (): void => undefined;

export function createUnavailablePort<T extends object>(
  message: string,
  overrides: Partial<T> = {}
): T {
  return new Proxy(overrides as Record<PropertyKey, unknown>, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      if (EVENT_SUBSCRIPTION.test(prop)) return () => unsubscribed;
      return unavailableAsync(`${message} (${String(prop)})`);
    },
  }) as T;
}
