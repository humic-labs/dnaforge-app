import { test, expect } from './base-fixtures';

test('bundled sequence fonts are ready in the document and genome canvas worker @evidence', async ({
  page,
}) => {
  const bases = 'ACGT'.repeat(30_000);
  await page.route('**/harness-fixtures/s288c_chr1.gb', (route) =>
    route.fulfill({
      contentType: 'text/plain',
      body: `LOCUS       font_guard            ${bases.length} bp    DNA     linear\nFEATURES             Location/Qualifiers\nORIGIN\n        1 ${bases}\n//\n`,
    })
  );
  await page.goto('/?harness=s288c_chr1');
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __canvasWorkerDebug?: { lifecycle: string };
              }
            ).__canvasWorkerDebug?.lifecycle
        ),
      {
        message: 'Genome canvas worker must load bundled fonts before receiving the canvas',
      }
    )
    .toBe('ready');
  const faces = await page.evaluate(() =>
    Array.from(document.fonts, (face) => ({
      family: face.family.replace(/['"]/g, ''),
      weight: face.weight,
      status: face.status,
    })).filter((face) => face.family === 'JetBrains Mono')
  );
  expect(faces).toEqual(
    [400, 500, 600, 700].map((weight) => ({
      family: 'JetBrains Mono',
      weight: String(weight),
      status: 'loaded',
    }))
  );
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
    )
  ).toMatch(/^'JetBrains Mono'/);
});

test('a missing bundled sequence font fails startup visibly instead of silently substituting an OS font', async ({
  page,
}) => {
  await page.route(/jetbrains-mono-latin-400-normal(?:-[\w-]+)?\.woff2$/, (route) => route.abort());
  await page.goto('/?harness=puc19');
  await expect(page.getByRole('alert')).toContainText("The sequence display font didn't load.");
  await expect(page.getByTestId('sequence-canvas-interactive')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
});
