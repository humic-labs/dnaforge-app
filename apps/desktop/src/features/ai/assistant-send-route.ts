import {
  userMessage,
  userMessagePayload,
  userMessageValue,
  withUserMessage,
} from '@waypoint/user-messages';
import type { AgentTransport } from '../../platform';
import {
  DEFAULT_ASSISTANT_CLI_PERMISSION_MODE,
  hostedAiEnabledInThisBuild,
  type AssistantHostDescriptor,
  type AssistantRouteState,
} from './assistant-hosts';
import {
  getActiveAssistantRoute,
  getAssistantHostDescriptorsForRuntime,
  getDefaultAssistantRouteCandidates,
  getAssistantRouteLabel,
  getAssistantRouteReadiness,
  getAssistantRouteReadinessLabel,
  isAssistantRouteSendBlocked,
  isAssistantRouteUnresolved,
  shortenModelName,
  type AssistantRouteReadiness,
  type AssistantRouteSelection,
} from './assistant-routes';
import { getProviderMeta, type ProviderName } from './providers';

export type AssistantSendRouteResolution =
  | { status: 'unresolved' }
  | { status: 'blocked'; preferred: AssistantRouteSelection | null }
  | { status: 'selected'; route: AssistantRouteSelection }
  | {
      status: 'fallback';
      route: AssistantRouteSelection;
      preferred: AssistantRouteSelection;
      preferredReadiness: AssistantRouteReadiness;
    };

export function resolveAssistantSendRoute(
  state: AssistantRouteState,
  hostedAiEnabled: boolean = hostedAiEnabledInThisBuild(),
  hostDescriptors: readonly AssistantHostDescriptor[] = getAssistantHostDescriptorsForRuntime()
): AssistantSendRouteResolution {
  if (isAssistantRouteUnresolved(state, hostDescriptors)) return { status: 'unresolved' };
  const preferred = getActiveAssistantRoute(state, hostedAiEnabled, hostDescriptors);
  if (!preferred) return { status: 'blocked', preferred: null };
  if (!isAssistantRouteSendBlocked(state, hostDescriptors)) {
    return { status: 'selected', route: preferred };
  }
  if (
    state.assistantRoute?.kind === 'cli' &&
    preferred.kind === 'cli' &&
    preferred.transport === 'claude-agent-sdk' &&
    (preferred.permissionMode ?? DEFAULT_ASSISTANT_CLI_PERMISSION_MODE) === 'native-cli' &&
    !state.agentDetectError &&
    state.agentDetection?.claudeCode.auth === 'unauthenticated' &&
    state.agentDetection.codex?.authMode === 'chatgpt' &&
    !state.cliExecutablePathOverrides?.['claude-agent-sdk'] &&
    !state.cliExecutablePathOverrides?.['codex-sdk'] &&
    !state.cliModelSettings?.['codex-sdk']?.serviceTier
  ) {
    const codex = getDefaultAssistantRouteCandidates(state, hostDescriptors).find(
      ({ selection, availability }) =>
        selection.kind === 'cli' && selection.transport === 'codex-sdk' && availability === 'ready'
    );
    if (codex) {
      return {
        status: 'fallback',
        route: codex.selection,
        preferred,
        preferredReadiness: 'needs-login',
      };
    }
  }
  return { status: 'blocked', preferred };
}

export function isAssistantSendRouteUsable(
  resolution: AssistantSendRouteResolution
): resolution is Extract<AssistantSendRouteResolution, { status: 'selected' | 'fallback' }> {
  return resolution.status === 'selected' || resolution.status === 'fallback';
}

export function unavailableAssistantSendRouteError(
  resolution: Extract<AssistantSendRouteResolution, { status: 'unresolved' | 'blocked' }>,
  state: AssistantRouteState
): Error {
  if (resolution.status === 'unresolved') {
    return withUserMessage(
      new Error('Assistant route discovery is pending.'),
      'failure.still-checking-available-ai-routes-try-again-in-a-moment'
    );
  }
  const preferred = resolution.preferred;
  if (!preferred) {
    return withUserMessage(
      new Error('No executable AI route is available in this build.'),
      'assistant.routeUnavailable'
    );
  }
  if (preferred.kind === 'hosted') {
    const readiness = getAssistantRouteReadiness(preferred, state);
    const label =
      getAssistantRouteReadinessLabel(readiness) ?? userMessage('assistant.unavailable');
    return withUserMessage(
      new Error(`Hosted route readiness: ${readiness}`),
      userMessagePayload('assistant.hostedNotReady', { reason: userMessageValue(label) })
    );
  }
  return withUserMessage(
    new Error('The selected AI route is not configured or ready.'),
    'assistant.routeNotReady'
  );
}

const CLI_VENDOR_LABELS: Record<AgentTransport, string> = {
  'claude-agent-sdk': 'Anthropic',
  'codex-sdk': 'OpenAI',
};

function providerLabel(provider: ProviderName): string {
  try {
    return getProviderMeta(provider).label;
  } catch {
    return provider;
  }
}

function routeName(route: AssistantRouteSelection): string {
  if (route.kind === 'provider') return `${providerLabel(route.provider)} API`;
  return getAssistantRouteLabel(route);
}

function routeDestination(route: AssistantRouteSelection): string {
  if (route.kind === 'cli') return `${routeName(route)} (${CLI_VENDOR_LABELS[route.transport]})`;
  if (route.kind === 'provider') {
    return `${routeName(route)} (${shortenModelName(route.model)})`;
  }
  if (route.kind === 'hosted') return `DNAForge AI (${route.tier === 'deep' ? 'Deep' : 'Auto'})`;
  return routeName(route);
}

function unavailableReason(
  route: AssistantRouteSelection,
  readiness: AssistantRouteReadiness
): string {
  if (readiness === 'needs-login') {
    return route.kind === 'hosted' ? 'needs sign-in' : 'is signed out';
  }
  if (readiness === 'missing') return 'is not installed';
  if (readiness === 'needs-key') return 'has no API key';
  if (readiness === 'key-error') return 'failed its API key check';
  if (readiness === 'unavailable') return 'is unavailable';
  const label = getAssistantRouteReadinessLabel(readiness);
  return label ? `is unavailable (${label.toLowerCase()})` : 'is unavailable';
}

export function describeAssistantRouteFallback(
  resolution: Extract<AssistantSendRouteResolution, { status: 'fallback' }>
): string {
  return `${routeName(resolution.preferred)} ${unavailableReason(
    resolution.preferred,
    resolution.preferredReadiness
  )} — sent with ${routeDestination(resolution.route)}`;
}

export function describePendingAssistantRouteFallback(
  resolution: Extract<AssistantSendRouteResolution, { status: 'fallback' }>
): string {
  return describeAssistantRouteFallback(resolution).replace(' — sent with ', ' — will send with ');
}
