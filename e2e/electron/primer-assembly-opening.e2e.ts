// @electron-lane linux
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  buildPrimerArtifact,
  serializePrimerArtifact,
} from '../../apps/desktop/src/features/primers/public/primer-artifact';
import { buildSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import {
  driveOpeningWorkflow,
  driveRawPackageOpeningWorkflow,
  openingFixture,
} from './helpers/primer-assembly-opening-workflow.cjs';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';

const caseRelative = 'review-project/Cases/cumate-red-oe-pcr';
const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'primer-assembly-opening' });
    const content = readFileSync(workspace.gbFile, 'utf8');
    const parsed = parseGenBankFull(content);
    const assemblies = [
      'edited-mg1655',
      'PQ010742.1-primer-map',
      'NC_000913.3-MG1655-primer-map',
      'edited-yhim-yhin-locus',
      'AY048742.1-pKD3-primer-map',
      'assembly.primer.json',
      'assembly.png',
    ];
    const documentIds = assemblies.map(() => randomUUID());
    for (const [index, name] of assemblies.entries()) {
      const root = join(workspace.dir, caseRelative, 'Final assemblies', name);
      mkdirSync(join(root, '.forge'), { recursive: true });
      writeFileSync(join(root, `${name}.gb`), content);
      writeFileSync(
        join(root, '.forge', 'plasmid.json'),
        JSON.stringify({
          ...buildSequencePackageDocument({
            id: documentIds[index],
            name,
            product: { file: `${name}.gb`, topology: 'circular' },
            members: [],
          }),
          formatVersion: 8,
          userAttachments: {},
          evidenceRuns: undefined,
        })
      );
    }
    for (const name of ['YHIM-EXT-F', 'CUMATE-CAT-OE-F']) {
      const path = join(workspace.dir, caseRelative, 'Attached primers', `${name}.primer.json`);
      mkdirSync(join(path, '..'), { recursive: true });
      const artifact = await buildPrimerArtifact({
        id: randomUUID(),
        name,
        catalogNumber: `E2E4087-${name}`,
        sequence: parsed.sequence.slice(0, 20),
        workspaceRoot: workspace.dir,
        artifactPath: path,
        binding: {
          id: randomUUID(),
          targetDocumentId: documentIds[0],
          targetFilePath: join(
            workspace.dir,
            caseRelative,
            'Final assemblies',
            assemblies[0],
            `${assemblies[0]}.gb`
          ),
          targetLength: parsed.sequence.length,
          targetTopology: 'circular',
          targetFileContentHash: `sha256:${createHash('sha256').update(content).digest('hex')}`,
          targetNormalizedSequenceHash: `sha256:${createHash('sha256').update(parsed.sequence.toUpperCase()).digest('hex')}`,
          start: 0,
          end: 20,
          strand: 1,
        },
        actor: 'fixture',
        source: 'manual',
      });
      writeFileSync(path, serializePrimerArtifact(artifact));
    }
    workspace.git('add .');
    workspace.git('commit -m "Add attached primers and extensionless assembly packages"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('double-click opens attached primers and every Final assemblies sequence package', async ({
  page,
  workspace,
}, testInfo) => {
  const result = await driveOpeningWorkflow(page, openingFixture(workspace.dir, caseRelative));
  const raw = await driveRawPackageOpeningWorkflow(
    page,
    openingFixture(workspace.dir, caseRelative)
  );
  expect(result).toMatchObject({
    status: 'passed',
    primerCount: 2,
    assemblyCount: 7,
    failures: [],
  });
  expect(raw).toMatchObject({ status: 'passed', packageCount: 7, failures: [] });
  await testInfo.attach('primer-assembly-opening-state', {
    body: JSON.stringify(result),
    contentType: 'application/json',
  });
  await testInfo.attach('final-assembly-opened', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
