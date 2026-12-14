import { expect, type TestInfo } from '@playwright/test';

export type FrameBudgetMode = 'enforce' | 'record';

export function frameBudgetMode(env: NodeJS.ProcessEnv = process.env): FrameBudgetMode {
  return env.DNAFORGE_FRAME_BUDGETS === 'record' ? 'record' : 'enforce';
}

export const FRAME_BUDGETS_ENFORCED = frameBudgetMode() === 'enforce';

export interface FrameBudgetOptions {
  soft?: boolean;
}

export interface FrameBudget {
  atMost(label: string, actual: number, limit: number, options?: FrameBudgetOptions): void;
  atLeast(label: string, actual: number, limit: number, options?: FrameBudgetOptions): void;
}

export function frameBudget(
  testInfo: TestInfo,
  mode: FrameBudgetMode = frameBudgetMode()
): FrameBudget {
  const check = (label: string, actual: number, limit: number, within: boolean, op: string) => {
    if (mode === 'enforce') return within;
    testInfo.annotations.push({
      type: within ? 'frame-budget-met' : 'frame-budget-missed',
      description: `${label}: ${actual} (budget ${op} ${limit}; recorded, not enforced on this machine)`,
    });
    return true;
  };
  return {
    atMost(label, actual, limit, options) {
      if (!check(label, actual, limit, actual <= limit, '<=')) {
        (options?.soft ? expect.soft : expect)(actual, label).toBeLessThanOrEqual(limit);
      }
    },
    atLeast(label, actual, limit, options) {
      if (!check(label, actual, limit, actual >= limit, '>=')) {
        (options?.soft ? expect.soft : expect)(actual, label).toBeGreaterThanOrEqual(limit);
      }
    },
  };
}
