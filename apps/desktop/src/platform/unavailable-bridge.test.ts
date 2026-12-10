import { describe, expect, it } from 'vitest';

import { createUnavailablePort } from './unavailable-bridge';

type Port = {
  read(path: string): Promise<string>;
  onChanged(listener: () => void): () => void;
  onMarkdownAdopted(listener: (pageId: string) => void): () => void;
};

describe('createUnavailablePort', () => {
  it('returns a synchronous unsubscribe for event subscriptions', () => {
    const port = createUnavailablePort<Port>('Native notebook commands are unavailable.');
    const unsubscribe = port.onMarkdownAdopted(() => undefined);
    expect(unsubscribe).toBeTypeOf('function');
    expect(unsubscribe()).toBeUndefined();
  });

  it('rejects other methods with the unavailable message', async () => {
    const port = createUnavailablePort<Port>('Native notebook commands are unavailable.');
    await expect(port.read('a.md')).rejects.toThrow(
      'Native notebook commands are unavailable. (read)'
    );
  });

  it('prefers an override and is not thenable', () => {
    const unsubscribe = () => undefined;
    const port = createUnavailablePort<Port>('Unavailable.', { onChanged: () => unsubscribe });
    expect(port.onChanged(() => undefined)).toBe(unsubscribe);
    expect((port as unknown as { then?: unknown }).then).toBeUndefined();
  });
});
