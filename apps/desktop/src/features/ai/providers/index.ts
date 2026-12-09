import type { LanguageModel } from 'ai';
import {
  PROVIDERS,
  createModelFromProviderMeta as createSharedModelFromProviderMeta,
  customProviderMeta,
  normalizeCustomProviderDefinition,
  normalizeGoogleToolSchema,
  type BuiltInProviderName,
  type CustomProviderDefinition,
  type CustomProviderName,
  type OpenAICompatibleModelFilter,
  type ProviderCredentialMeta,
  type ProviderMeta,
  type ProviderModelDiscovery,
  type ProviderModelFactory,
  type ProviderName,
} from '../../../shared/ai-providers';

export {
  PROVIDERS,
  normalizeCustomProviderDefinition,
  normalizeGoogleToolSchema,
  type BuiltInProviderName,
  type CustomProviderDefinition,
  type CustomProviderName,
  type OpenAICompatibleModelFilter,
  type ProviderCredentialMeta,
  type ProviderMeta,
  type ProviderModelDiscovery,
  type ProviderModelFactory,
  type ProviderName,
};

let customProviderDefinitions: CustomProviderDefinition[] = [];

export function createCustomProviderId(label: string): CustomProviderName {
  const slug =
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'endpoint';
  const suffix = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Date.now().toString(36);
  return `custom:${slug}-${suffix}`;
}

export function replaceCustomProviderDefinitions(
  definitions: readonly CustomProviderDefinition[]
): void {
  const normalized = definitions.map(normalizeCustomProviderDefinition);
  const ids = new Set<ProviderName>(PROVIDERS.map((provider) => provider.name));
  for (const definition of normalized) {
    if (ids.has(definition.id)) throw new Error(`Duplicate provider ID "${definition.id}".`);
    ids.add(definition.id);
  }
  customProviderDefinitions = normalized;
}

export function getCustomProviderDefinitions(): CustomProviderDefinition[] {
  return customProviderDefinitions.map((definition) => ({ ...definition }));
}

export function getAllProviderMetas(): ProviderMeta[] {
  return [...PROVIDERS, ...customProviderDefinitions.map(customProviderMeta)];
}

export function isRegisteredProviderName(value: string): value is ProviderName {
  return getAllProviderMetas().some((provider) => provider.name === value);
}

export function getProviderMeta(providerName: ProviderName): ProviderMeta {
  const meta = getAllProviderMetas().find((provider) => provider.name === providerName);
  if (!meta) throw new Error(`No metadata for provider "${providerName}"`);
  return meta;
}

export function getDefaultModel(providerName: ProviderName): string {
  return getProviderMeta(providerName).defaultModel;
}

export function isProviderModelRetired(providerName: ProviderName, model: string): boolean {
  return getProviderMeta(providerName).retiredModels?.includes(model) ?? false;
}

export function filterRetiredProviderModels(
  providerName: ProviderName,
  models: string[]
): string[] {
  const retiredModels = getProviderMeta(providerName).retiredModels;
  if (!retiredModels?.length) return models;
  const retired = new Set(retiredModels);
  return models.filter((model) => !retired.has(model));
}

export function createModelFromProviderMeta(
  provider: ProviderMeta,
  apiKey: string,
  modelId?: string
): LanguageModel {
  return createSharedModelFromProviderMeta(provider, apiKey, modelId, {
    directBrowserAccess: true,
  });
}

export async function createModel(
  providerName: ProviderName,
  apiKey: string,
  modelId?: string
): Promise<LanguageModel> {
  return createModelFromProviderMeta(getProviderMeta(providerName), apiKey, modelId);
}
