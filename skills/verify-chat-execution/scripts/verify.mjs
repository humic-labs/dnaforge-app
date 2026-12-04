#!/usr/bin/env node
import { runDesktopVerification } from '../../../scripts/ci/desktop-verification.mjs';

runDesktopVerification({
  fixtureCommits: true,
  sources: [
    'apps/desktop/src/features/ai/orchestration/conversation-execution.ts',
    'apps/desktop/src/features/ai/orchestration/conversation-execution.test.ts',
    'apps/desktop/src/features/ai/orchestration/chat-runtime.ts',
    'apps/desktop/src/features/ai/orchestration/chat-queue.ts',
    'apps/desktop/src/features/ai/orchestration/run-chat-turn.ts',
    'apps/desktop/src/features/ai/orchestration/chat-turn-lifecycle.ts',
    'apps/desktop/src/features/ai/orchestration/execute-cli-turn.ts',
    'apps/desktop/src/features/ai/orchestration/execute-hosted-turn.ts',
    'apps/desktop/src/features/ai/orchestration/execute-hosted-codex-turn.ts',
    'apps/desktop/src/features/ai/orchestration/chat-queue.integration.test.ts',
    'apps/desktop/src/features/ai/orchestration/chat-queue.test.ts',
    'apps/desktop/src/features/ai/orchestration/chat-stop.integration.test.ts',
    'apps/desktop/src/features/ai/orchestration/run-chat-turn.test.ts',
    'apps/desktop/src/features/ai/orchestration/chat-turn-lifecycle.test.ts',
    'apps/desktop/src/features/ai/orchestration/chat-execution.workflow.test.ts',
  ],
  testArgs: [
    'src/features/ai/orchestration/conversation-execution.test.ts',
    'src/features/ai/orchestration/chat-queue.integration.test.ts',
    'src/features/ai/orchestration/chat-queue.test.ts',
    'src/features/ai/orchestration/chat-stop.integration.test.ts',
    'src/features/ai/orchestration/run-chat-turn.test.ts',
    'src/features/ai/orchestration/chat-turn-lifecycle.test.ts',
    'src/features/ai/orchestration/chat-execution.workflow.test.ts',
  ],
});
