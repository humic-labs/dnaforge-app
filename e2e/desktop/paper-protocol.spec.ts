import {
  PAPER_PROTOCOL_ALTERNATE_PATH,
  paperProtocolScenario,
  PAPER_PROTOCOL_PATH,
} from '../../apps/desktop/src/test/scenarios/paper-protocol';
import { TestHarness } from './helpers/test-harness';
import { expect, test } from './scenario-fixtures';

test('@evidence paper-derived protocol opens, exposes holes, and saves an honest local edit', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario(paperProtocolScenario());

  await expect(desktopPage.getByTestId('chat-composer')).toBeVisible();
  await expect(desktopPage.getByTestId('pdf-tab')).toBeVisible();
  await expect(desktopPage.getByTestId('scientific-document-tab')).toBeVisible();
  await expect(desktopPage.getByTestId('protocol-review-workspace')).toHaveCount(0);
  await expect(desktopPage.getByTestId('paper-evidence-pane')).toHaveCount(0);
  await expect(desktopPage.getByLabel('Document title')).toHaveValue(
    'Paper-derived cloning protocol'
  );
  await expect(
    desktopPage.getByRole('link', { name: 'Open immutable Benchling source reference' })
  ).toHaveAttribute('href', 'https://doi.org/10.1000/example');
  await expect(desktopPage.getByLabel('Step 2 content')).toHaveValue(
    'Primer pExample_F was used at 10 µM.'
  );
  await expect(desktopPage.getByLabel('Step 3 content')).toHaveValue(/UNRESOLVED REFERENCE/);
  await expect(desktopPage.locator('.pdf-text-layer')).toContainText('Protein Purification');
  await expect(
    desktopPage.getByRole('button', { name: 'Step 1: Protein Purification' })
  ).toBeVisible();

  await expect(desktopPage.locator('[data-source-evidence-segment]')).toHaveCount(0);

  const secondStep = desktopPage.locator(
    '[data-protocol-step-id="paper-protocol-step-supplement"]'
  );
  await secondStep.getByRole('button', { name: 'Page 2' }).click();
  await expect(desktopPage.getByLabel('Current PDF page')).toHaveValue('2');
  await expect(desktopPage.locator('.pdf-text-layer')).toContainText('Supplementary Table S3');

  await desktopPage.getByRole('button', { name: 'Previous page' }).click();
  await desktopPage.getByRole('button', { name: 'Step 3: Hole: unresolved reference' }).click();
  await expect(
    desktopPage.locator('[data-protocol-step-id="paper-protocol-step-hole"]')
  ).toHaveAttribute('data-review-selected', 'true');

  const editedText = 'Cells were lysed, then the locally reviewed sample was retained.';
  await desktopPage.getByLabel('Step 1 content').fill(editedText);
  await expect(desktopPage.getByText('Unsaved', { exact: true })).toBeVisible();
  await expect(
    desktopPage.locator('[data-protocol-step-id="paper-protocol-step-hole"]')
  ).toHaveAttribute('data-review-selected', 'true');
  await desktopPage.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(desktopPage.getByText('Saved', { exact: true })).toBeVisible();

  const persistedText = await new TestHarness(desktopPage).getFileContent(PAPER_PROTOCOL_PATH);
  expect(persistedText).not.toBeNull();
  if (persistedText === null) throw new Error('Saved protocol bytes are unavailable.');
  const persisted = JSON.parse(persistedText);
  expect(persisted.steps[0].content.content[0].content[0]).toEqual({
    type: 'text',
    text: editedText,
  });
  expect(persisted.steps[2].content.content[0].content[0].text).toContain('UNRESOLVED REFERENCE');
  expect(persisted.version.sourceVersionId).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(persisted.provenance.provider).toBe('local-pdf');
  expect(persisted.paperProtocol).toMatchObject({
    candidate: { status: 'selected', ordinal: 1 },
    draft: { revision: 2, state: 'draft' },
  });
  expect(persisted.paperProtocol.evidence).not.toContainEqual(
    expect.objectContaining({ stepId: 'paper-protocol-step-source' })
  );
  expect(persisted.paperProtocol.gaps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ stepId: 'paper-protocol-step-hole' }),
      expect.objectContaining({
        stepId: 'paper-protocol-step-source',
        missing: expect.stringMatching(/edited/i),
      }),
    ])
  );

  const alternateText = await new TestHarness(desktopPage).getFileContent(
    PAPER_PROTOCOL_ALTERNATE_PATH
  );
  expect(alternateText).not.toBeNull();
  const alternate = JSON.parse(alternateText ?? '{}');
  expect(alternate.paperProtocol.candidate).toMatchObject({ status: 'proposed', ordinal: 2 });
  expect(alternate.paperProtocol.candidate.candidateSetId).toBe(
    persisted.paperProtocol.candidate.candidateSetId
  );
});
