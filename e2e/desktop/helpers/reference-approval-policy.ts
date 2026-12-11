import type { RendererTestWindow } from '../../../apps/desktop/src/test/renderer-test-bridge';
import type { Page } from '@playwright/test';

export async function readCreateReferenceApprovalPolicy(page: Page): Promise<boolean> {
  const policy = await page.evaluate(async () => {
    const readPolicy = (window as unknown as RendererTestWindow).__test
      ?.hostedToolRequiresUserApproval;
    if (readPolicy === undefined) return { status: 'missing' } as const;
    if (typeof readPolicy !== 'function') {
      throw new Error('The renderer tool approval policy accessor is unavailable.');
    }
    const required: unknown = await readPolicy('create_reference');
    if (typeof required !== 'boolean') {
      throw new Error('The renderer tool approval policy returned a nonboolean decision.');
    }
    return { status: 'available', required } as const;
  });
  if (policy.status === 'available') return policy.required;
  try {
    const { readLegacyReferenceApprovalPolicy } = await import('./source-reference-approval.mjs');
    return readLegacyReferenceApprovalPolicy();
  } catch (sourceError) {
    throw new Error(
      'The renderer tool approval policy accessor is unavailable and no verified legacy source matches.',
      { cause: sourceError }
    );
  }
}
