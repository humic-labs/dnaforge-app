// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { e2eSessionToken } from './fixtures/session-token';
import { getApiUrl, waitForSidecar } from './helpers/accepted-assembly-mcp';
import { matchScore } from '../../apps/desktop/src/features/ai/tools/skill-relevance';

test('skill discovery preserves metadata boundaries through Electron and MCP', async ({
  page,
  workspace,
}) => {
  expect(workspace.dir).toBeTruthy();
  const apiUrl = await getApiUrl(page);
  await waitForSidecar(apiUrl);
  await page.evaluate(async () => {
    for (const skill of [
      {
        name: 'specificity-review',
        description:
          'Use a CRISPR guide design workflow to assess PAM compatibility and off-target risk.',
        enabled: true,
        provider: 'all' as const,
      },
      {
        name: 'invoice-analysis',
        description: 'Review unpaid vendor invoices and payment dates.',
        enabled: true,
        provider: 'all' as const,
      },
      {
        name: 'cas9-cut-loci-disabled',
        description: 'Check whether Cas9 might cut unintended loci.',
        enabled: false,
        provider: 'all' as const,
      },
      {
        name: 'cas9-cut-loci-claude',
        description: 'Check whether Cas9 might cut unintended loci.',
        enabled: true,
        provider: 'claude-agent-sdk' as const,
      },
    ]) {
      const result = await window.electronAPI.agentCapabilities.saveSkill({
        ...skill,
        instructions: 'PRIVATE_DISCOVERY_SKILL_BODY',
        scope: 'global',
        workspacePath: null,
      });
      if (!result.ok) throw new Error(result.error);
    }
  });

  const live =
    process.env.DNAFORGE_E2E_LIVE_EXTERNAL === '1' && Boolean(process.env.TYPESAFE_API_KEY);
  const query = live ? 'Check whether Cas9 might cut unintended loci' : 'specificity-review';
  if (live) {
    expect(
      matchScore(
        {
          name: 'specificity-review',
          description:
            'Use a CRISPR guide design workflow to assess PAM compatibility and off-target risk.',
          source: null,
        },
        query
      )
    ).toBe(0);
  }
  const response = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DNAForge-Session': e2eSessionToken(),
      'X-DNAForge-Agent-Identity': 'local-in-app-chat',
      'X-DNAForge-Agent-Capabilities': 'read-workspace',
    },
    body: JSON.stringify({
      name: 'search_skills',
      arguments: { query, provider: 'codex-sdk', limit: 8 },
    }),
  });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body).toMatchObject({ ok: true, status: 'completed' });
  const result = JSON.stringify(body.result);
  expect(result).toContain('skill://all/specificity-review/SKILL.md');
  expect(result).not.toContain('cas9-cut-loci-disabled');
  expect(result).not.toContain('cas9-cut-loci-claude');
  expect(result).not.toContain('PRIVATE_DISCOVERY_SKILL_BODY');
  expect(result).not.toContain('directoryPath');
});
