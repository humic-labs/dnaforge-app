import { test, expect, applyScenarioInPage } from './scenario-fixtures';

type CompletableScenario = Promise<void> & { finish: () => void };

declare global {
  interface Window {
    __scenarioFixtureOperation?: WeakRef<CompletableScenario>;
  }
}

test('scenario setup survives collection while the test awaits its completion', async ({
  page,
}) => {
  await page.evaluate(() => {
    Object.assign(window, {
      __scenarios: {
        applyScenarioDev: () => {
          let finish!: () => void;
          const operation = Object.assign(
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
            { finish: () => finish() }
          );
          window.__scenarioFixtureOperation = new WeakRef(operation);
          return operation;
        },
      },
    });
  });
  const completion = applyScenarioInPage(page, {}).then(
    () => null,
    (error: Error) => error
  );
  await page.waitForFunction(() => Boolean(window.__scenarioFixtureOperation));
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('HeapProfiler.collectGarbage');
    const retained = await page.evaluate(() => {
      const operation = window.__scenarioFixtureOperation!.deref();
      operation?.finish();
      return Boolean(operation);
    });
    expect(retained).toBe(true);
    expect(await completion).toBeNull();
  } finally {
    await session.detach();
  }
});

test('scenario setup still propagates its application error', async ({ page }) => {
  await page.evaluate(() => {
    Object.assign(window, {
      __scenarios: {
        applyScenarioDev: () => Promise.reject(new Error('scenario setup rejected')),
      },
    });
  });
  await expect(applyScenarioInPage(page, {})).rejects.toThrow('scenario setup rejected');
});
