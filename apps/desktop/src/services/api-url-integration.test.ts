// @vitest-environment node

import { describe, it, expect } from 'vitest';
import { ServiceManager } from './service-manager';

describe('API URL single source of truth', () => {
  it('serviceManager fails closed before platform initialization supplies the URL', () => {
    const mgr = new ServiceManager();
    expect(() => mgr.getBaseUrl()).toThrow(
      'ServiceManager base URL is not initialized. Call initPlatform() before making sidecar requests.'
    );
  });

  it('setBaseUrl changes the URL for all subsequent getBaseUrl calls', () => {
    const mgr = new ServiceManager();
    mgr.setBaseUrl('http://runtime-sidecar.test.invalid');
    expect(mgr.getBaseUrl()).toBe('http://runtime-sidecar.test.invalid');
    const fetchUrl = `${mgr.getBaseUrl()}/toolbox/status`;
    expect(fetchUrl).toBe('http://runtime-sidecar.test.invalid/toolbox/status');
  });
});
