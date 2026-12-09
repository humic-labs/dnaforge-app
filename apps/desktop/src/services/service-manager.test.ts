// @vitest-environment node

import { describe, it, expect } from 'vitest';

import { ServiceManager } from './service-manager';

const TEST_BASE_URL = 'http://service-manager.test.invalid';
const CUSTOM_BASE_URL = 'http://custom-sidecar.test.invalid';
const UPDATED_BASE_URL = 'http://updated-sidecar.test.invalid';

describe('ServiceManager', () => {
  it('requires a base URL before requests can be made', () => {
    const uninitialized = new ServiceManager();
    expect(() => uninitialized.getBaseUrl()).toThrow(
      'ServiceManager base URL is not initialized. Call initPlatform() before making sidecar requests.'
    );
  });

  it('accepts custom base URL via constructor', () => {
    const custom = new ServiceManager(CUSTOM_BASE_URL);
    expect(custom.getBaseUrl()).toBe(CUSTOM_BASE_URL);
  });

  it('updates base URL via setBaseUrl()', () => {
    const manager = new ServiceManager(TEST_BASE_URL);
    expect(manager.getBaseUrl()).toBe(TEST_BASE_URL);
    manager.setBaseUrl(UPDATED_BASE_URL);
    expect(manager.getBaseUrl()).toBe(UPDATED_BASE_URL);
  });

  it('rejects empty base URLs', () => {
    expect(() => new ServiceManager().setBaseUrl('   ')).toThrow(
      'ServiceManager base URL cannot be empty.'
    );
  });
});
