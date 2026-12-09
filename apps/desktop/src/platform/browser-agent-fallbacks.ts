import { userMessage } from '@waypoint/user-messages';
import type { PlatformBridge } from './types';
import { DEFAULT_MCP_HTTP_PORT } from '../shared/mcp-http';
import { BUILT_IN_AGENT_PERMISSION_CATALOG } from '../shared/agent-permissions';

export function createBrowserAgentFallbacks(
  runtime: 'hosted-browser' | 'browser-mock'
): Pick<PlatformBridge, 'agentCapabilities' | 'agentAttachments' | 'agentSdk' | 'agentSession'> {
  const hosted = runtime === 'hosted-browser';
  const message = (mockMessage: string) =>
    hosted ? userMessage('hosted.agentUnavailable') : mockMessage;
  const unavailable = (mockMessage: string) => ({
    ok: false as const,
    error: message(mockMessage),
  });
  const managedSkills = 'Managed skills are not available in the browser mock.';
  const skillCatalog = 'The skill catalog is not available in the browser mock.';
  const probesUnavailable = 'Agent SDK probes are not available in the browser mock.';
  const attachmentsUnavailable = 'AI attachments are not available in the browser mock.';

  const missing = {
    cli: 'missing' as const,
    path: null,
    auth: 'unauthenticated' as const,
    defaultModel: null,
  };
  const missingProviders = () => ({
    claudeCode: { ...missing, keychainEntryPresent: null, credentialsFilePresent: null },
    codex: { ...missing, authMode: null, authFilePresent: false },
  });
  const registration = () => ({
    state: 'development-build' as const,
    launcher: null,
    clients: [],
  });

  return {
    agentCapabilities: {
      discover: async (request) => ({
        schemaVersion: 1,
        snapshotId: `${runtime}-${request.provider}`,
        provider: request.provider,
        providerVersion: null,
        accountFingerprint: null,
        workspaceFingerprint: null,
        capturedAt: hosted ? Date.now() : 0,
        controls: [],
      }),
      resolve: async () => ({ ok: false, reason: 'stale-snapshot' as const }),
      inspectSkill: async () =>
        unavailable('Skill inspection is not available in the browser mock.'),
      forkConversation: async () =>
        unavailable('Conversation forking is not available in the browser mock.'),
      listManaged: async () => ({ commands: [], skills: [], memory: [] }),
      saveSkill: async () => unavailable(managedSkills),
      importSkill: async () => unavailable(managedSkills),
      setSkillEnabled: async () => unavailable(managedSkills),
      setProviderSkillEnabled: async () =>
        unavailable('CLI skill policies are not available in the browser mock.'),
      listSkillPacks: async () => [],
      browseSkillPack: async () => unavailable(skillCatalog),
      reviewCatalogSkill: async () => unavailable(skillCatalog),
      installCatalogSkill: async () => unavailable(skillCatalog),
      removeSkill: async () => unavailable(managedSkills),
    },
    agentAttachments: {
      capture: async () => unavailable(attachmentsUnavailable),
      read: async () => unavailable(attachmentsUnavailable),
    },
    agentSdk: {
      detect: hosted
        ? async () => missingProviders()
        : async (_pathOverrides) => missingProviders(),
      getHelperLifecycleSnapshot: async () => ({
        active: 0,
        started: 0,
        settled: 0,
        peakActive: 0,
      }),
      getExternalMcpRegistration: async () => registration(),
      refreshExternalMcpRegistration: async () => registration(),
      getMcpHttpStatus: async () => ({
        enabled: false,
        port: DEFAULT_MCP_HTTP_PORT,
        allowedHosts: [],
        state: 'unavailable' as const,
        url: null,
      }),
      setMcpHttp: async (settings) => ({
        ...settings,
        state: 'unavailable' as const,
        url: null,
      }),
      probeMatrix: async () =>
        hosted
          ? []
          : (['codex-sdk', 'claude-agent-sdk'] as const).map((transport) => ({
              transport,
              cliInstalled: false,
              authenticated: false,
              sdkVersion: null,
              cliVersion: null,
              toolAccess: 'none' as const,
              permission: {
                mode: 'unsupported' as const,
                promptSurface: 'not_supported' as const,
                nonInteractiveDenial: 'not_supported' as const,
              },
              releaseMode: 'unsupported' as const,
              stop: {
                modelStream: 'not_supported' as const,
                providerTool: 'not_supported' as const,
                childProcessReaping: 'not_supported' as const,
                mechanisms: [],
                userVisibleStopState: 'unsupported' as const,
              },
              warnings: [probesUnavailable],
            })),
      onTraceEvent: () => () => undefined,
      onAuthEvent: () => () => undefined,
      cancelQuery: async () => ({ ok: true, cancelled: false }),
      authenticate: async (transport, options) => ({
        authId: options?.authId ?? `${runtime}-auth`,
        transport,
        ok: false,
        status: 'not_installed' as const,
        command: [],
        output: '',
        error: message('Agent CLI sign-in is not available in the browser mock.'),
        durationMs: 0,
      }),
      query: async (transport) => ({
        transport,
        ok: false,
        text: '',
        error: message(probesUnavailable),
        durationMs: 0,
      }),
    },
    agentSession: {
      onEvent: () => () => undefined,
      start: async (request) => ({
        sessionId: request.sessionId ?? (hosted ? crypto.randomUUID() : 'browser-mock-session'),
        provider: request.provider,
        authorityProfileId: request.authorityProfileId,
        ok: false,
        text: '',
        error: hosted
          ? 'Local CLI agent sessions are not available in the browser. Use DNAForge AI after joining Hosted AI participation.'
          : 'Agent sessions are not available in the browser mock.',
        durationMs: 0,
        stopState: 'failed' as const,
        workspaceProvenance: {
          policy: request.workspaceGrounding,
          grounded: false,
          completedWorkspaceTools: [],
          completedWorkspaceResources: [],
        },
      }),
      cancel: async () => ({ ok: true, cancelled: false, state: 'not_found' as const }),
      get: async () => null,
      listSchedules: async () => [],
      cancelSchedule: async () => ({ ok: false, schedule: null }),
      listAlwaysAllowRules: async () => [],
      setAlwaysAllowRuleEnabled: async () => [],
      removeAlwaysAllowRule: async () => [],
      permissionCatalog: async () => BUILT_IN_AGENT_PERMISSION_CATALOG,
    },
  };
}
