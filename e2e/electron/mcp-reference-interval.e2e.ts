// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';
import { fixturePath } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { listAllTools } from './helpers/mcp-tool-list';

const CHROM = 'chrIV';
const CHROM_LENGTH = 1_531_933;
const EXPECTED_SEQUENCE = 'ACACCACACCCA';

type ReferenceIntervalRead = {
  ok: true;
  operation: 'read';
  interval: {
    chrom: string;
    start0: number;
    end0: number;
    strand: '+' | '-';
    length: number;
  };
  provenance: {
    sourceId: string;
    fastaPath?: string;
    chrom: string;
    start0: number;
    end0: number;
    chromosomeLength: number;
    requestedLength: number;
    sequenceFingerprint?: string;
  };
  sequence: string;
};

test.describe('reference interval over real MCP', () => {
  test('@tripwire reads exact workspace FASTA bases with provenance', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    const relevantConsoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /reference|fasta|genome|mcp|renderer/i.test(message.text())
      ) {
        relevantConsoleErrors.push(message.text());
      }
    });

    const sourceFixtureRoot = fixturePath('yeastChrIVIndexedDir');
    const workspaceRelativeRoot = 'indexed-reference';
    const workspaceSourceRoot = join(workspace.dir, workspaceRelativeRoot);
    const outsideRoot = mkdtempSync(join(dirname(workspace.dir), 'e2e2425-outside-'));
    mkdirSync(workspaceSourceRoot);
    copyFileSync(join(sourceFixtureRoot, 'chrIV.fa'), join(workspaceSourceRoot, 'chrIV.fa'));
    copyFileSync(
      join(sourceFixtureRoot, 'chrIV.fa.fai'),
      join(workspaceSourceRoot, 'chrIV.fa.fai')
    );

    await waitForSidecar(await getApiUrl(page));
    const client = new Client({ name: 'e2e2425-reference-interval-e2e', version: '0.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    try {
      const tools = (await listAllTools(client)).tools.map((entry) => entry.name);
      expect(tools).toContain('inspect_reference_interval');

      const result = await callStdioTool<ReferenceIntervalRead>(
        client,
        'inspect_reference_interval',
        {
          sourcePath: `${workspaceRelativeRoot}/chrIV.fa`,
          chrom: CHROM,
          start0: 0,
          end0: EXPECTED_SEQUENCE.length,
          strand: '+',
          operation: 'read',
        }
      );

      expect(result).toMatchObject({
        ok: true,
        operation: 'read',
        interval: {
          chrom: CHROM,
          start0: 0,
          end0: EXPECTED_SEQUENCE.length,
          strand: '+',
          length: EXPECTED_SEQUENCE.length,
        },
        provenance: {
          sourceId: `${workspaceRelativeRoot}/chrIV.fa`,
          fastaPath: `${workspaceRelativeRoot}/chrIV.fa`,
          chrom: CHROM,
          start0: 0,
          end0: EXPECTED_SEQUENCE.length,
          chromosomeLength: CHROM_LENGTH,
          requestedLength: EXPECTED_SEQUENCE.length,
        },
        sequence: EXPECTED_SEQUENCE,
      });
      expect(result.provenance.sequenceFingerprint).toMatch(/^[0-9a-f]{8}$/);

      const overLimit = await client.callTool({
        name: 'inspect_reference_interval',
        arguments: {
          sourcePath: `${workspaceRelativeRoot}/chrIV.fa`,
          chrom: CHROM,
          start0: 0,
          end0: 50_001,
          strand: '+',
          operation: 'read',
        },
      });
      expect(overLimit.isError).toBe(true);
      const errorText = overLimit.content.find((block) => block.type === 'text');
      expect(errorText?.type).toBe('text');
      const errorEnvelope = JSON.parse(
        errorText && errorText.type === 'text' ? errorText.text : '{}'
      ) as Record<string, unknown>;
      expect(errorEnvelope).toMatchObject({
        ok: false,
        status: 'failed',
        error: {
          code: 'OVER_LIMIT',
          message: expect.stringMatching(/50001 bp.*capped at 50000 bp/i),
          details: {
            domainCode: 'OVER_LIMIT',
            requestedLength: 50_001,
            maxInlineBp: 50_000,
          },
        },
      });

      const outsideFasta = join(outsideRoot, 'escape.fa');
      writeFileSync(outsideFasta, '>outside\nACGT\n', 'utf8');
      symlinkSync(outsideFasta, join(workspaceSourceRoot, 'escape.fa'));
      const symlinkEscape = await callStdioToolFailure(client, {
        sourcePath: `${workspaceRelativeRoot}/escape.fa`,
        chrom: 'outside',
        start0: 0,
        end0: 4,
        strand: '+',
        operation: 'read',
      });
      expect(symlinkEscape).toMatchObject({
        ok: false,
        status: 'failed',
        error: {
          code: 'MISSING_SOURCE',
          message: expect.stringMatching(/outside-root/),
          details: { domainCode: 'MISSING_SOURCE' },
        },
      });

      const inertPayload = 'SECRET_TOKEN=fixture-only';
      const craftedFastaPath = join(workspaceSourceRoot, 'crafted.fa');
      writeFileSync(craftedFastaPath, `${inertPayload}\n`, 'utf8');
      writeFileSync(
        `${craftedFastaPath}.fai`,
        `chrSecret\t${inertPayload.length}\t0\t${inertPayload.length}\t${inertPayload.length + 1}\n`,
        'utf8'
      );
      const craftedSource = await callStdioToolFailure(client, {
        sourcePath: `${workspaceRelativeRoot}/crafted.fa`,
        chrom: 'chrSecret',
        start0: 0,
        end0: 12,
        strand: '+',
        operation: 'read',
      });
      expect(craftedSource).toMatchObject({
        ok: false,
        status: 'failed',
        error: {
          code: 'INVALID_SOURCE',
          message: expect.stringMatching(/IUPAC nucleotide alphabet/),
          details: { domainCode: 'INVALID_SOURCE' },
        },
      });
      expect(JSON.stringify(craftedSource)).not.toContain(inertPayload);

      const craftedSearch = await callStdioToolFailure(client, {
        sourcePath: `${workspaceRelativeRoot}/crafted.fa`,
        chrom: 'chrSecret',
        start0: 0,
        end0: inertPayload.length,
        strand: '+',
        operation: 'search',
        motif: 'AAA',
      });
      expect(craftedSearch).toMatchObject({
        ok: false,
        status: 'failed',
        error: {
          code: 'INVALID_SOURCE',
          message: expect.stringMatching(/IUPAC nucleotide alphabet/),
          details: { domainCode: 'INVALID_SOURCE' },
        },
      });
      expect(JSON.stringify(craftedSearch)).not.toContain(inertPayload);
    } finally {
      await client.close();
      rmSync(outsideRoot, { recursive: true, force: true });
    }

    expect(pageErrors, 'page errors during indexed-reference MCP read').toEqual([]);
    expect(relevantConsoleErrors, 'reference/FASTA/MCP console errors').toEqual([]);
  });
});

async function callStdioTool<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect((response as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: T } }).structuredContent.result;
}

async function callStdioToolFailure(
  client: Client,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const response = await client.callTool({ name: 'inspect_reference_interval', arguments: args });
  expect(response.isError).toBe(true);
  const errorText = response.content.find((block) => block.type === 'text');
  expect(errorText?.type).toBe('text');
  return JSON.parse(errorText && errorText.type === 'text' ? errorText.text : '{}') as Record<
    string,
    unknown
  >;
}

async function getApiUrl(page: Page): Promise<string> {
  const apiUrl = await page.evaluate(() => window.electronAPI?.config?.getApiUrl?.());
  if (!apiUrl) throw new Error('E2E-2425 sidecar URL is unavailable.');
  return apiUrl;
}

async function waitForSidecar(apiUrl: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`);
          return response.ok;
        } catch {
          return false;
        }
      },
      { timeout: 45_000, intervals: [250, 500, 1_000] }
    )
    .toBe(true);
}
