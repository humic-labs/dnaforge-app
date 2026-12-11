// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, fileTreeItemByName, test as base } from './electron-fixtures';
import { pngAttachment } from '../helpers/test-attachments';

const cases = [
  {
    id: 'spliced',
    bases: 'ATGAAATTT',
    location: 'join(1..3,7..9)',
    qualifiers: '',
    query: 'MF',
    start: 1,
    end: 9,
  },
  {
    id: 'frame',
    bases: 'AATGAAA',
    location: '1..7',
    qualifiers: '                     /codon_start=2\n',
    query: 'MK',
    start: 2,
    end: 7,
  },
  {
    id: 'mitochondrial',
    bases: 'ATATGA',
    location: '1..6',
    qualifiers: '                     /transl_table=2\n',
    query: 'MW',
    start: 1,
    end: 6,
  },
  {
    id: 'selenocysteine',
    bases: 'ATGTGA',
    location: '1..6',
    qualifiers:
      '                     /transl_except=(pos:4..6,aa:Sec)\n                     /translation="MU"\n',
    query: 'MU',
    start: 1,
    end: 6,
  },
] as const;

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    for (const fixture of cases) {
      const path = join(workspace.dir, `annotation-${fixture.id}.gb`);
      writeFileSync(
        path,
        `LOCUS       ANNOTATION_${fixture.id.toUpperCase()}        ${fixture.bases.length} bp    DNA     linear SYN 01-JAN-2000\nDEFINITION  Annotation translation acceptance.\nACCESSION   .\nVERSION     .\nFEATURES             Location/Qualifiers\n     CDS             ${fixture.location}\n                     /gene="acceptance_gene"\n${fixture.qualifiers}ORIGIN\n        1 ${fixture.bases.toLowerCase()}\n//\n`,
        { flag: 'wx' }
      );
      workspace.files.push(path);
    }
    await use(workspace);
  },
});

test.use({ sidecarOwnership: 'electron' });

for (const fixture of cases) {
  test(`annotation-aware Find returns ${fixture.query} for ${fixture.id}`, async ({
    page,
  }, info) => {
    await fileTreeItemByName(page, `annotation-${fixture.id}.gb`).dblclick();
    const viewer = page.locator('[data-testid="sequence-viewer-container"]:visible');
    await expect(viewer).toBeVisible();
    await viewer.click({ position: { x: 24, y: 24 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    const shell = page.locator('[data-testid="findbar-shell"]:visible');
    await shell.getByRole('button', { name: 'Search mode: DNA bases', exact: true }).click();
    await shell.getByLabel('Search pattern').fill(fixture.query);
    const rows = shell.getByTestId('findbar-aa-result-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('acceptance_gene');
    await expect(rows.first()).toContainText(`${fixture.start} → ${fixture.end}`);
    await rows.first().click();
    await expect(rows.first()).toHaveAttribute('aria-current', 'true');
    await info.attach(
      `annotation-${fixture.id}-visible-result`,
      pngAttachment(await page.screenshot())
    );
    await info.attach(`annotation-${fixture.id}-expected-and-observed`, {
      body: Buffer.from(JSON.stringify({ fixture, visible: await rows.allTextContents() })),
      contentType: 'application/json',
    });
  });
}

test('selenocysteine protein creation matches the displayed annotated translation', async ({
  page,
  workspace,
}, info) => {
  await fileTreeItemByName(page, 'annotation-selenocysteine.gb').dblclick();
  await expect(page.locator('[data-testid="sequence-viewer-container"]:visible')).toBeVisible();
  let target: { clientX: number; clientY: number } | null = null;
  await expect
    .poll(async () => {
      target = await page.evaluate(() => {
        const diagnostics = (
          window as unknown as {
            __sequenceViewerDiagnostics?: {
              hitTargetAt(
                x: number,
                y: number
              ): {
                type: string;
                annotation?: { name: string; type: string; start: number; end: number };
              } | null;
            };
          }
        ).__sequenceViewerDiagnostics;
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[data-testid="sequence-canvas-interactive"]'
        );
        if (!canvas || !diagnostics) return null;
        const rect = canvas.getBoundingClientRect();
        for (let y = 4; y < rect.height - 4; y += 3) {
          for (let x = 4; x < rect.width - 4; x += 3) {
            const clientX = rect.left + x;
            const clientY = rect.top + y;
            if (document.elementFromPoint(clientX, clientY) !== canvas) continue;
            const hit = diagnostics.hitTargetAt(clientX, clientY);
            const annotation = hit?.annotation;
            if (
              hit?.type === 'annotation' &&
              annotation?.type === 'CDS' &&
              annotation.name === 'acceptance_gene' &&
              annotation.start === 1 &&
              annotation.end === 6
            ) {
              return { clientX, clientY };
            }
          }
        }
        return null;
      });
      return target;
    })
    .not.toBeNull();
  await page.mouse.click(target!.clientX, target!.clientY, { button: 'right' });
  const create = page.getByRole('menuitem', { name: /Create amino acid sequence/i });
  await expect(create).toBeEnabled();
  await create.dispatchEvent('mousedown');
  const dialog = page.getByTestId('create-amino-acid-sequence-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('create-amino-acid-sequence-preview')).toHaveText('MU');
  await page.getByTestId('create-amino-acid-sequence-name').fill('Acceptance selenoprotein');
  const relativePath = (await page
    .getByTestId('create-amino-acid-sequence-destination')
    .textContent())!.trim();
  await page.getByTestId('create-amino-acid-sequence-confirm').click();
  await expect(dialog).toBeHidden();
  const artifact = JSON.parse(readFileSync(join(workspace.dir, relativePath), 'utf8'));
  expect(artifact.fields.sequence.aminoAcids).toBe('MU');
  const entities = await page.evaluate(() =>
    window.electronAPI.lims.queryEntities({ kind: 'protein', nameLike: 'Acceptance selenoprotein' })
  );
  expect(entities).toHaveLength(1);
  await expect(page.getByTestId('protein-residue-track')).toContainText('MU');
  await info.attach('annotation-created-native-protein', {
    body: Buffer.from(JSON.stringify({ artifact, entities })),
    contentType: 'application/json',
  });
});
