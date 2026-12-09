import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { _resetToolboxState } from '../../hooks/useToolboxStatus';
import { serviceManager } from '../../services/service-manager';
import type { CapabilityStatus, ComponentStatus } from '../scenarios/types';

export function setupToolboxRenderer() {
  const fetchMock = vi.fn();
  beforeEach(() => {
    _resetToolboxState();
    vi.stubGlobal('electronAPI', {
      config: { getSidecarStatus: vi.fn().mockResolvedValue('ready') },
    });
    serviceManager.setBaseUrl('http://toolbox-sidecar.test.invalid');
    vi.stubGlobal('fetch', fetchMock.mockReset());
  });

  afterEach(() => {
    cleanup();
    _resetToolboxState();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return fetchMock;
}

export function toolboxResponse(capabilities: unknown[] = []) {
  return { ok: true, json: async () => ({ capabilities }) };
}

export function builtinCapability(
  id: string,
  label: string,
  status: CapabilityStatus['status'],
  components: ComponentStatus[] = []
): CapabilityStatus {
  return { id, label, status, tier: 'base', source: 'builtin', auto_install: true, components };
}
