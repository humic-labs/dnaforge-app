import type { ApiClient } from '@waypoint/api-client';
import { createRendererSidecarApiClient, hostedExternalLookupBaseUrl } from './sidecar-session';

function normalizeBaseUrl(baseUrl: string | undefined): string | null {
  const trimmed = baseUrl?.trim();
  return trimmed ? trimmed : null;
}

export class ServiceManager {
  private baseUrl: string | null;

  constructor(baseUrl?: string) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  getBaseUrl(): string {
    if (!this.baseUrl) {
      throw new Error(
        'ServiceManager base URL is not initialized. Call initPlatform() before making sidecar requests.'
      );
    }
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    const normalized = normalizeBaseUrl(url);
    if (!normalized) {
      throw new Error('ServiceManager base URL cannot be empty.');
    }
    this.baseUrl = normalized;
  }

  client(): ApiClient {
    return createRendererSidecarApiClient(this.getBaseUrl());
  }

  getExternalLookupBaseUrl(): string {
    return hostedExternalLookupBaseUrl() ?? this.getBaseUrl();
  }

  externalLookupClient(): ApiClient {
    return createRendererSidecarApiClient(this.getExternalLookupBaseUrl());
  }
}

export const serviceManager = new ServiceManager();
