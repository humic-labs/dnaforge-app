// @electron-lane linux
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { jsonAttachment } from '../helpers/test-attachments';

const DISPLAY_LABEL = 'M744_RS09680';
const DNA = `${'ATGGCCGAC'.repeat(33)}TAA`;
const GENBANK = `LOCUS       E2E4722      300 bp    DNA     linear SYN 01-JAN-2026
DEFINITION  CDS label edge context menu fixture.
FEATURES             Location/Qualifiers
     CDS             1..300
                     /label="${DISPLAY_LABEL}"
                     /product="DNA primase"
ORIGIN
        1 ${DNA}
//`;

test('right-click on the first pixel the viewer reports as a CDS opens that CDS menu', async ({
  page,
  workspace,
}, info) => {
  const path = join(workspace.dir, 'e2e-4722-cds-label-edge.gb');
  writeFileSync(path, GENBANK);
  await page.waitForFunction(
    () => typeof (window as unknown as DesktopTestWindow).__test?.openSequenceTab === 'function'
  );
  await page.evaluate(
    (file) => (window as unknown as DesktopTestWindow).__test.openSequenceTab(file),
    path
  );
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 30_000 });

  const firstCdsPoint = () =>
    page.evaluate((label) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[data-testid="sequence-canvas-interactive"]'
      );
      const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
      if (!canvas || !diagnostics?.hitTargetAt) return null;
      const rect = canvas.getBoundingClientRect();
      for (let y = 8; y < Math.min(rect.height - 8, 1200); y += 2) {
        for (let x = 8; x < Math.min(rect.width - 8, 1200); x += 4) {
          const clientX = rect.left + x;
          const clientY = rect.top + y;
          const hit = diagnostics.hitTargetAt(clientX, clientY);
          if (hit?.type !== 'annotation' || hit.annotation?.type !== 'CDS') continue;
          const name = String(hit.annotation.name ?? hit.annotation.label ?? '');
          if (name.includes(label)) return { clientX, clientY, canvasTop: rect.top };
        }
      }
      return null;
    }, DISPLAY_LABEL);

  await expect.poll(firstCdsPoint, { timeout: 15_000 }).not.toBeNull();
  const target = (await firstCdsPoint())!;
  await info.attach('first-cds-point', jsonAttachment(target));
  await page.mouse.click(target.clientX, target.clientY, { button: 'right' });
  await expect(page.getByText('Attach Primers')).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: info.outputPath('context-menu.png') });
  await expect(
    page.getByRole('menuitem', { name: `View Structure (${DISPLAY_LABEL})` })
  ).toBeVisible({ timeout: 10_000 });
});
