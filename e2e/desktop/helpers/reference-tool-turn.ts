import { expect, type Page } from '@playwright/test';
import type { z } from 'zod';
import type { createReferenceSchema } from '../../../apps/desktop/src/features/ai/tools/create-reference';
import {
  approvePendingToolMutation,
  createMockToolResponse,
  expandAIPanel,
  sendAIMessage,
  type MockLLM,
} from './ai-test-helpers';
import { readCreateReferenceApprovalPolicy } from './reference-approval-policy';

export async function sendReferenceTurn(
  page: Page,
  model: MockLLM,
  turn: { prompt: string; reply: string; reference: z.input<typeof createReferenceSchema> },
  ...preceding: ReturnType<typeof createMockToolResponse>[]
) {
  model.setNextResponses([
    ...preceding,
    createMockToolResponse([{ name: 'create_reference', input: turn.reference }], turn.reply),
  ]);
  await expandAIPanel(page);
  const approval = await readCreateReferenceApprovalPolicy(page);
  await sendAIMessage(page, turn.prompt);
  if (approval) await approvePendingToolMutation(page, 'create_reference');
  else await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await model.waitForIdle();
  if (!approval) await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
}
