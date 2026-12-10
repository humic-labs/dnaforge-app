// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { callStdioTool } from './helpers/accepted-assembly-mcp';
import { runGibsonAgentWorkflow } from '../helpers/gibson-agent-workflow.mjs';

test('assembly drafting and acceptance retain full tailed primers without source attachments', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'assembly-primer-ownership', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      let root = '';
      let beforeBindings: unknown;
      let sourceFiles: Array<{ path: string; digest: string }> = [];
      let expectedPrimers: Array<{ name: string; sequence: string; pbs: { sequence: string } }> =
        [];
      const digest = (path: string) =>
        createHash('sha256').update(readFileSync(path)).digest('hex');
      const bindingRows = () =>
        page.evaluate(async () =>
          window.electronAPI.db.select('SELECT * FROM primer_bindings ORDER BY id', [])
        );
      const evidence = await runGibsonAgentWorkflow({
        page,
        repo: resolve(__dirname, '../..'),
        call: async (name: string, args: Record<string, unknown>) => {
          if (name === 'draft_design_assembly' && !sourceFiles.length) {
            const folders = await page.evaluate(() => window.__test.getWorkspaceFoldersForTest());
            root = folders.find((folder) => folder.name === 'Primer development')!.path;
            const imports = join(root, 'imports');
            sourceFiles = readdirSync(imports, { recursive: true, withFileTypes: true })
              .filter((entry) => entry.isFile() && entry.name.endsWith('.gb'))
              .map((entry) => join(entry.parentPath, entry.name))
              .map((path) => ({ path, digest: digest(path) }));
            expect(sourceFiles).toHaveLength(2);
            beforeBindings = await bindingRows();
          }
          const result = await callStdioTool(client, name, args);
          if (name === 'get_design') {
            expectedPrimers = result.primers.flatMap((pair) => [pair.forward, pair.reverse]);
          }
          if (name === 'draft_design_assembly' || name === 'finalize_design_assembly') {
            expect(await bindingRows()).toEqual(beforeBindings);
            for (const source of sourceFiles) expect(digest(source.path)).toBe(source.digest);
          }
          return result;
        },
      });
      const saved = await page.evaluate(
        async (root) =>
          window.electronAPI.db.select<
            Array<{
              id: string;
              name: string;
              sequence: string;
            }>
          >(
            "SELECT p.id,p.name,p.sequence FROM primers p JOIN workspaces w ON w.id=p.workspace_id WHERE w.path=? AND p.origin='assembly'",
            [root]
          ),
        root
      );
      expect(saved).toHaveLength(4);
      const artifacts = [];
      for (const primer of saved) {
        const expected = expectedPrimers.find((value) => value.name === primer.name)!;
        expect(expected).toBeDefined();
        const read = await callStdioTool(client, 'get_primer', {
          primerId: primer.id,
          workspace: root,
        });
        expect(read.sequence.bases).toBe(expected.sequence);
        expect(read.bindings).toEqual([]);
        expect(read.annealing).toEqual({
          pbsSequence: expected.pbs.sequence,
          overhangSequence: expected.sequence.slice(0, -expected.pbs.sequence.length),
        });
        expect(read.annealing.overhangSequence).toHaveLength(30);
        artifacts.push(read);
      }
      expect(errors).toEqual([]);
      await testInfo.attach('assembly-primer-ownership', {
        body: JSON.stringify({ evidence, sourceFiles, saved, artifacts, errors }),
        contentType: 'application/json',
      });
      await testInfo.attach('accepted-assembly', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    },
    { label: 'Assembly primer ownership' }
  );
});
