import type { AgentHelperLifecycleSnapshot } from '../agent-helper-lifecycle';
import type { ExternalMcpRegistrationSnapshot } from '../external-mcp-registration';
import type {
  AgentAuthEnvelopeShape,
  AgentAuthOptionsShape,
  AgentAuthResultShape,
  AgentCancelQueryResultShape,
  AgentCliPathOverridesShape,
  AgentMcpServerLaunchShape,
  AgentProviderProbeShape,
  AgentQueryOptionsShape,
  AgentQueryResultShape,
  AgentSdkDetectionShape,
  AgentTraceEnvelopeShape,
  AgentTransport,
} from '../agent-runtime-ipc';
import { defineGroup, event, invoke } from './contract';

export const agentSdkContract = defineGroup('agentSdk', {
  detect: invoke<[pathOverrides?: AgentCliPathOverridesShape], AgentSdkDetectionShape>(),
  getHelperLifecycleSnapshot: invoke<[], AgentHelperLifecycleSnapshot>(),
  getExternalMcpRegistration: invoke<[], ExternalMcpRegistrationSnapshot>(),
  refreshExternalMcpRegistration: invoke<[], ExternalMcpRegistrationSnapshot>(),
  probeMatrix: invoke<[], AgentProviderProbeShape[]>(),
  cancelQuery: invoke<[queryId: string], AgentCancelQueryResultShape>(),
  authenticate: invoke<
    [transport: AgentTransport, options?: AgentAuthOptionsShape],
    AgentAuthResultShape
  >(),
  query: invoke<
    [transport: AgentTransport, prompt: string, options?: AgentQueryOptionsShape],
    AgentQueryResultShape
  >(),
  getMcpBridgeLaunchForTest: invoke<[], AgentMcpServerLaunchShape>().conditionallyExposed(),
  onTraceEvent: event<[payload: AgentTraceEnvelopeShape]>().channel('agentSdk:traceEvent'),
  onAuthEvent: event<[payload: AgentAuthEnvelopeShape]>().channel('agentSdk:authEvent'),
});
