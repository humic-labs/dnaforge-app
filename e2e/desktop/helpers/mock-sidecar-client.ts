import type { Page } from '@playwright/test';
import type { ToolboxStatusResponse } from './scenarios';

export async function applySidecarScenario(page: Page, initialScenario: ToolboxStatusResponse) {
  let currentState = initialScenario;

  await page.route('**/toolbox/status', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(currentState),
    });
  });

  await page.route('**/health', (route) => {
    const url = route.request().url();
    if (url.endsWith('/health') && !url.includes('/toolbox/')) {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok' }),
      });
    } else {
      route.continue();
    }
  });

  await page.route('**/toolbox/retry/**', (route) => {
    const url = route.request().url();
    const capId = url.split('/').pop() ?? '';
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ retrying: true, capability: capId }),
    });
  });

  await page.route('**/toolbox/health/**', (route) => {
    const url = route.request().url();
    const capId = url.split('/').pop() ?? '';
    const cap = currentState.capabilities.find((c) => c.id === capId);
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        capability: capId,
        status: cap?.status ?? 'unavailable',
        url: '',
      }),
    });
  });

  return {
    setState(scenario: ToolboxStatusResponse) {
      currentState = scenario;
    },

    getState() {
      return currentState;
    },
  };
}
