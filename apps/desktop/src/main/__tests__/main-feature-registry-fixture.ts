import { vi } from 'vitest';

vi.mock('../features/reference-assets', () => ({
  referenceAssetsFeature: { id: 'reference-assets' },
}));
vi.mock('../features/auth', () => ({ authFeature: { id: 'auth' } }));
vi.mock('../features/download-open', () => ({ downloadOpenFeature: { id: 'download-open' } }));
vi.mock('../features/beta-attribution', () => ({
  betaAttributionFeature: { id: 'beta-attribution' },
}));
vi.mock('../features/share-links', () => ({ shareLinksFeature: { id: 'share-links' } }));
vi.mock('../features/native-documents', () => ({ nativeDocuments: {} }));
vi.mock('../features/agent-tools-bridge', () => ({ agentToolsBridge: {} }));
vi.mock('../features/mcp-http', () => ({ startMcpHttpServices: () => undefined }));
vi.mock('../features/workspace-sync', () => ({ workspaceSync: {} }));
vi.mock('../features/file-associations', () => ({
  fileAssociations: {},
  fileAssociationsFeature: { id: 'file-associations' },
}));
