// @vitest-environment node

import { describe, expect, it } from 'vitest';

import { appServerNotificationAsCodexSdkEvent } from '../local-codex-app-server';
import { LOCAL_CODEX_PROTOCOL } from '../local-codex-protocol';
import { CODEX_SDK_THREAD_ITEM_POLICY } from '../native-tool-capabilities';

describe('local Codex App Server capability discovery', () => {
  it('anchors required App Server methods in the reviewed protocol contract', () => {
    for (const method of LOCAL_CODEX_PROTOCOL.requiredClientMethods) {
      expect(LOCAL_CODEX_PROTOCOL.reviewedUpstreamMethods.client).toContain(method);
    }
    for (const method of LOCAL_CODEX_PROTOCOL.requiredServerMethods) {
      expect(LOCAL_CODEX_PROTOCOL.reviewedUpstreamMethods.server).toContain(method);
    }
    expect(LOCAL_CODEX_PROTOCOL.reviewedUpstreamMethods.notification).toEqual(
      expect.arrayContaining([
        'error',
        'item/agentMessage/delta',
        'item/completed',
        'item/plan/delta',
        'item/reasoning/summaryTextDelta',
        'item/started',
        'turn/completed',
        'turn/plan/updated',
        'turn/started',
      ])
    );
  });

  it('classifies every thread item adapted from Codex App Server notifications', () => {
    const appServerItems = [
      'agentMessage',
      'reasoning',
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'webSearch',
      'plan',
      'error',
    ];
    const adaptedTypes = appServerItems.map((type) => {
      const event = appServerNotificationAsCodexSdkEvent({
        method: 'item/completed',
        params: { item: { id: `item-${type}`, type } },
      }) as { item: { type: string } };
      return event.item.type;
    });

    expect(adaptedTypes).toEqual(Object.keys(CODEX_SDK_THREAD_ITEM_POLICY));

    for (const method of ['turn/plan/updated', 'item/plan/delta'] as const) {
      const event = appServerNotificationAsCodexSdkEvent({
        method,
        params: { turnId: 'turn-1', itemId: 'plan-1', delta: 'step', plan: [] },
      }) as { item: { type: string } };
      expect(Object.keys(CODEX_SDK_THREAD_ITEM_POLICY)).toContain(event.item.type);
    }
  });
});
