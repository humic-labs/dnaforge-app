import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const RETIRED_V1_CHANNELS = [
  'HOSTED_AI_GATEWAY_EXECUTE_NATIVE_TOOL_CHANNEL',
  'HOSTED_AI_GATEWAY_CANCEL_NATIVE_TOOL_CHANNEL',
  'HOSTED_AI_GATEWAY_START_STREAM_CHANNEL',
  'HOSTED_AI_GATEWAY_CANCEL_STREAM_CHANNEL',
  'HOSTED_AI_GATEWAY_VALIDATE_TURN_BINDING_CHANNEL',
  'HOSTED_AI_GATEWAY_RELEASE_TURN_BINDING_CHANNEL',
  'HOSTED_AI_GATEWAY_RECORD_TOOL_OBSERVATION_CHANNEL',
  'HOSTED_AI_GATEWAY_CLAIM_TOOL_CHANNEL',
  'HOSTED_AI_GATEWAY_COMPLETE_TOOL_CLAIM_CHANNEL',
  'HOSTED_AI_GATEWAY_CANCEL_TOOL_CLAIM_CHANNEL',
  'HOSTED_AI_GATEWAY_CANCEL_WORKFLOW_CHANNEL',
  'HOSTED_AI_GATEWAY_GET_WORKFLOW_AUTHORITY_CHANNEL',
] as const;

describe('hostedAi IPC surface retirement', () => {
  it('does not register retired v1 hostedAi channels in main IPC or preload', () => {
    const gatewayIpc = readFileSync(resolve(__dirname, 'hosted-ai-gateway.ts'), 'utf8');
    const preload = readFileSync(resolve(__dirname, '../../preload/index.ts'), 'utf8');

    for (const channel of RETIRED_V1_CHANNELS) {
      expect(gatewayIpc).not.toContain(`mainIpc.handle(${channel}`);
      expect(preload).not.toContain(channel);
    }
    expect(preload).not.toContain('executeNativeTool:');
  });

  it('threads supervision.shellSupervision instead of hardcoding destructive-only in Hosted Codex', () => {
    const gatewayIpc = readFileSync(resolve(__dirname, 'hosted-ai-gateway.ts'), 'utf8');
    expect(gatewayIpc).not.toContain("shellSupervision: 'destructive-only'");
    expect(gatewayIpc).toContain('shellSupervision: supervision.shellSupervision');
    expect(gatewayIpc).toContain('preapprovedByWorkflow');
    expect(gatewayIpc).toContain('projectScope');
  });
});
