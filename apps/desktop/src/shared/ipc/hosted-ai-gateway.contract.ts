import type {
  HostedAiContributionGateRequest,
  HostedAiContributionGateResult,
  HostedAiRawTraceDeletionResult,
  HostedAiRouteAvailabilityResult,
} from '../hosted-ai-gateway-ipc';
import { defineGroup, invoke } from './contract';

export const hostedAiGatewayContract = defineGroup('hostedAi', {
  prepareContribution: invoke<
    [request: HostedAiContributionGateRequest],
    HostedAiContributionGateResult
  >(),
  getRouteAvailability: invoke<[], HostedAiRouteAvailabilityResult>(),
  requestRawTraceDeletion: invoke<[], HostedAiRawTraceDeletionResult>(),
});
