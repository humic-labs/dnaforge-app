// @electron-lane linux
import { test, expect } from './electron-fixtures';
import {
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { extractToolTraffic } from '../helpers/tool-failure-gate';

test('agent authority survives more than one Settings page', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const baseUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());
  await expect
    .poll(
      async () =>
        page.evaluate(async (url) => {
          const response = await fetch(`${url}/mcp/caller`, { cache: 'no-store' });
          return response.status;
        }, baseUrl),
      { timeout: 30_000 }
    )
    .toBe(200);
  const callerId = await page.evaluate(async (url) => {
    const response = await fetch(`${url}/mcp/caller`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok || !body.ok || typeof body.caller?.agentIdentityId !== 'string') {
      throw new Error('The current caller could not be resolved.');
    }
    return body.caller.agentIdentityId as string;
  }, baseUrl);

  const readWorkspace = async (phase: string) => {
    const completion = `Workspace read complete: ${phase}.`;
    await page.evaluate(() => window.__test!.openChatTab());
    await setupCapturingToolLLM(page, [
      createToolCallSSE([{ name: 'get_workspace', input: {} }]),
      createTextSSE(completion),
    ]);

    const authorityStatuses: number[] = [];
    const displayQueries: string[] = [];
    const errors: string[] = [];
    const onResponse = (response: import('@playwright/test').Response) => {
      if (new URL(response.url()).pathname === '/mcp/caller')
        authorityStatuses.push(response.status());
    };
    const onRequest = (request: import('@playwright/test').Request) => {
      if (new URL(request.url()).pathname === '/agent-grants') displayQueries.push(request.url());
    };
    const onError = (error: Error) => errors.push(error.message);
    page.on('response', onResponse);
    page.on('request', onRequest);
    page.on('pageerror', onError);

    await sendWhenReady(page, `Read my current workspace (${phase}).`);
    await expect(page.getByTestId('assistant-message').last()).toContainText(completion, {
      timeout: 45_000,
    });

    const traffic = extractToolTraffic(await getCapturedToolRequests(page));
    expect(traffic.unreadableRequestCount).toBe(0);
    const callIds = new Set(
      traffic.calls.filter((call) => call.name === 'get_workspace').map((call) => call.id)
    );
    const results = traffic.results.filter((result) => callIds.has(result.toolUseId));
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((result) => !result.isError)).toBe(true);
    for (const result of results) {
      expect(JSON.parse(result.content)).toMatchObject({
        folders: expect.arrayContaining([expect.objectContaining({ path: workspace.dir })]),
      });
    }
    expect(authorityStatuses.length).toBeGreaterThan(0);
    expect(authorityStatuses.every((status) => status === 200)).toBe(true);
    expect(displayQueries).toEqual([]);
    expect(errors).toEqual([]);

    await page.getByTestId('agent-trace-group-toggle').last().click();
    await expect(
      page
        .locator(
          '[data-testid="tool-result"][data-tool-name="get_workspace"][data-tool-status="completed"]'
        )
        .last()
    ).toBeVisible();
    page.off('response', onResponse);
    page.off('request', onRequest);
    page.off('pageerror', onError);
  };
  await readWorkspace('before unrelated grants');

  const createdIds: string[] = [];
  try {
    await page.exposeFunction('__recordAuthorityFixtureGrant', (id: string) => createdIds.push(id));
    await page.evaluate(async (url) => {
      for (let index = 0; index < 201; index += 1) {
        const response = await fetch(`${url}/agent-grants/api-keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: `authority-fixture-${index}`, scopes: ['read-workspace'] }),
        });
        const body = await response.json();
        if (!response.ok || body.ok !== true)
          throw new Error(`Grant creation failed: ${response.status}`);
        await (
          window as unknown as { __recordAuthorityFixtureGrant(id: string): Promise<void> }
        ).__recordAuthorityFixtureGrant(body.grant.id);
      }
    }, baseUrl);
    expect(createdIds).toHaveLength(201);

    const pages = await page.evaluate(async (url) => {
      const firstResponse = await fetch(`${url}/agent-grants?includeDevTest=true`);
      const first = await firstResponse.json();
      if (!firstResponse.ok || !first.hasMore || typeof first.nextCursor !== 'string') {
        throw new Error('The first grant page did not expose its continuation.');
      }
      const secondResponse = await fetch(
        `${url}/agent-grants?includeDevTest=true&cursor=${encodeURIComponent(first.nextCursor)}`
      );
      if (!secondResponse.ok) throw new Error('The second grant page failed.');
      const second = await secondResponse.json();
      return {
        firstIds: first.grants.map((grant: { id: string }) => grant.id) as string[],
        secondIds: second.grants.map((grant: { id: string }) => grant.id) as string[],
        secondHasMore: second.hasMore,
        secondCursor: second.nextCursor,
      };
    }, baseUrl);
    expect(pages.firstIds).toHaveLength(200);
    expect(pages.firstIds).not.toContain(callerId);
    expect(pages.secondIds).toContain(callerId);
    expect(pages.firstIds.some((id) => pages.secondIds.includes(id))).toBe(false);
    const listedIds = new Set([...pages.firstIds, ...pages.secondIds]);
    expect(createdIds.every((id) => listedIds.has(id))).toBe(true);
    expect(pages.secondHasMore).toBe(pages.secondCursor !== null);
    await readWorkspace('after unrelated grants');
  } finally {
    await page.evaluate(
      async ({ url, ids }) => {
        for (const id of ids) {
          const response = await fetch(`${url}/agent-grants/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          });
          if (!response.ok) throw new Error(`Grant cleanup failed: ${response.status}`);
        }
      },
      { url: baseUrl, ids: createdIds }
    );
  }
});
