import { describe, expect, it, vi } from 'vitest';
import { createQuitPromptBinding } from './quit-prompt-binding';
import { settleStartupInterruptedByQuit } from './startup-quit-interruption';

function startupInFlight(): { startup: Promise<void>; fail: (error: Error) => void } {
  let fail: (error: Error) => void = () => undefined;
  const startup = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  return { startup, fail };
}

function quitBinding(outcome: 'accepted' | 'cancelled', onTeardown: () => void) {
  return createQuitPromptBinding({
    isSuppressed: () => true,
    isCutoverBuild: () => false,
    getDirty: () => ({ hasDirtyWork: false, details: '' }),
    isUpdateStaged: () => false,
    hasConsent: () => false,
    grantConsent: () => undefined,
    showDialog: async () => 'proceed',
    getWindow: () => null,
    schedule: (run) => run(),
    runQuit: async (controls) => {
      if (outcome === 'cancelled') {
        controls.restoreRenderer();
        return { cancelled: true };
      }
      controls.concealRenderer();
      onTeardown();
      return { cancelled: false };
    },
  });
}

describe('settleStartupInterruptedByQuit', () => {
  it('settles quietly when an accepted quit tears down the window while startup is loading', async () => {
    const { startup, fail } = startupInFlight();
    const record = vi.fn();
    const binding = quitBinding('accepted', () =>
      fail(new Error("ERR_FAILED (-2) loading 'file:///renderer/index.html?e2e=true'"))
    );
    const settled = settleStartupInterruptedByQuit(startup, binding.isQuitting, record);

    binding.onBeforeQuit({ preventDefault: () => undefined });

    await expect(settled).resolves.toBeUndefined();
    expect(record).toHaveBeenCalledOnce();
  });

  it('keeps reporting a startup failure when no quit was requested', async () => {
    const { startup, fail } = startupInFlight();
    const record = vi.fn();
    const binding = quitBinding('accepted', () => undefined);
    const settled = settleStartupInterruptedByQuit(startup, binding.isQuitting, record);
    const failure = new Error('database could not open');

    fail(failure);

    await expect(settled).rejects.toBe(failure);
    expect(record).not.toHaveBeenCalled();
  });

  it('keeps reporting a startup failure after the user cancels the quit', async () => {
    const { startup, fail } = startupInFlight();
    const record = vi.fn();
    const binding = quitBinding('cancelled', () => undefined);
    const settled = settleStartupInterruptedByQuit(startup, binding.isQuitting, record);
    const failure = new Error('database could not open');

    binding.onBeforeQuit({ preventDefault: () => undefined });
    await vi.waitFor(() => expect(binding.isQuitting()).toBe(false));
    fail(failure);

    await expect(settled).rejects.toBe(failure);
    expect(record).not.toHaveBeenCalled();
  });
});
