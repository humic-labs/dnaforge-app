// @electron-lane linux
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { expect, fileTreeItemByName, resolveSequenceDocumentId, test } from './electron-fixtures';
import { standaloneGenBankTest } from './fixtures/standalone-genbank';
import { collectLimsRuntimeFailures, expandLimsRegistry, openLimsRegistry } from './lims-shared';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { scrollWrapToPosition, wrapNucleotidePoint } from '../helpers/wrap-viewer';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function sequenceIdForPath(page: Page, path: string): Promise<number> {
  await expect
    .poll(
      () =>
        page.evaluate(async (targetPath) => {
          const rows = await window.electronAPI.db.select(
            `SELECT s.id FROM sequences s
               JOIN indexed_files f ON f.id = s.file_id
              WHERE f.path = ?`,
            [targetPath]
          );
          return (rows[0] as { id?: number } | undefined)?.id ?? null;
        }, path),
      { timeout: 20_000 }
    )
    .not.toBeNull();

  return page.evaluate(async (targetPath) => {
    const rows = await window.electronAPI.db.select(
      `SELECT s.id FROM sequences s
         JOIN indexed_files f ON f.id = s.file_id
        WHERE f.path = ?`,
      [targetPath]
    );
    const id = (rows[0] as { id?: number } | undefined)?.id;
    if (id == null) throw new Error(`Sequence identity missing for ${targetPath}`);
    return id;
  }, path);
}

async function createGuideOligo(
  page: Page,
  workspaceRoot: string,
  kind: 'DNA oligos' | 'RNA oligos',
  name: string,
  notation: string
): Promise<string> {
  const editorCountBefore = await page.getByTestId('primer-creation-tab').count();
  const picker = await openRootAddPicker(page, workspaceRoot);
  await picker.getByRole('menuitem', { name: kind }).click();
  const create = page
    .getByRole('menu', { name: `${kind} actions` })
    .getByRole('menuitem', { name: 'Create' });
  await create.focus();
  await create.press('Enter');

  const tab = page.locator('[data-testid="primer-creation-tab"]:visible');
  if (kind === 'DNA oligos') {
    await tab.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-local').click();
    await expect(tab.getByTestId('primer-tm-model-inline')).toContainText('Default (SantaLucia)');
  } else {
    await expect(tab.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
    await expect(tab.getByTestId('primer-tm-model-inline')).toHaveCount(0);
  }
  await tab.getByTestId('primer-name-input').fill(name);
  await tab.getByTestId('primer-sequence-input').fill(notation);
  await tab.getByRole('button', { name: 'Save Primer' }).click();
  await expect(page.getByTestId('primer-creation-tab')).toHaveCount(editorCountBefore, {
    timeout: 20_000,
  });

  const artifactPath = join(workspaceRoot, `${name}.primer.json`);
  await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);
  return artifactPath;
}

async function editGuideOligo(
  page: Page,
  artifactPath: string,
  originalName: string,
  editedName: string,
  editedNotation: string
): Promise<{ id: string; naturalSequence: string }> {
  await fileTreeItemByName(page, basename(artifactPath)).dblclick();
  const visibleTab = page.locator('[data-testid="primer-creation-tab"]:visible');
  await expect(visibleTab).toBeVisible();
  const metadata = visibleTab.getByTestId('entity-details-panel');
  await expect(metadata.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    originalName
  );
  await metadata.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await metadata.getByRole('textbox', { name: 'Name', exact: true }).fill(editedName);
  await metadata.getByRole('textbox', { name: 'Name', exact: true }).press('Tab');
  await visibleTab.getByTestId('primer-sequence-input').fill(editedNotation);
  await metadata.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(metadata).toHaveAttribute('data-editing', 'false');
  await expect
    .poll(() => {
      const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
        id: string;
        name: string;
        sequence: { bases: string };
        oligo?: { notation: string };
      };
      return {
        id: artifact.id,
        name: artifact.name,
        naturalSequence: artifact.sequence.bases,
        notation: artifact.oligo?.notation ?? artifact.sequence.bases,
      };
    })
    .toMatchObject({ name: editedName, notation: editedNotation });
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
    id: string;
    sequence: { bases: string };
  };
  return { id: artifact.id, naturalSequence: artifact.sequence.bases };
}

function clipboardText(electronApp: ElectronApplication) {
  return () => electronApp.evaluate(({ clipboard }) => clipboard.readText());
}

test.describe('standalone primer creation from Add', () => {
  test.beforeEach(async ({ page }) => {
    const associationPrompt = page.getByRole('status').filter({
      hasText: 'Make DNAForge the default app for',
    });
    await page.addLocatorHandler(associationPrompt, async () => {
      await associationPrompt.getByRole('button', { name: 'Not now', exact: true }).click();
    });
  });

  test('saves a DNA oligo and its history with no configured Git identity', async ({
    page,
    workspace,
    electronApp,
  }) => {
    const isolatedConfig = join(workspace.dir, '.git', 'empty-global-config');
    writeFileSync(isolatedConfig, '');
    for (const key of ['user.name', 'user.email']) {
      execFileSync('git', ['config', '--local', '--unset', key], { cwd: workspace.dir });
    }

    execFileSync('git', ['config', '--local', 'user.useConfigOnly', 'true'], {
      cwd: workspace.dir,
    });
    const previousEnv = await electronApp.evaluate((_electron, configPath) => {
      const keys = [
        'GIT_CONFIG_GLOBAL',
        'GIT_CONFIG_NOSYSTEM',
        'GIT_AUTHOR_NAME',
        'GIT_AUTHOR_EMAIL',
        'GIT_COMMITTER_NAME',
        'GIT_COMMITTER_EMAIL',
      ];
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      for (const key of keys) delete process.env[key];
      process.env.GIT_CONFIG_GLOBAL = configPath;
      process.env.GIT_CONFIG_NOSYSTEM = '1';
      return previous;
    }, isolatedConfig);
    try {
      const artifactPath = await createGuideOligo(
        page,
        workspace.dir,
        'DNA oligos',
        'NoGitIdentity',
        'ACGTTGCAAGTCCTGATCGA'
      );
      const savedOligo = fileTreeItemByName(page, basename(artifactPath));
      await expect(savedOligo).toBeVisible();
      await expect(savedOligo.locator('svg')).toHaveCount(1);
      await expect(savedOligo.locator('[data-file-type-icon="code"]')).toHaveCount(0);
      await savedOligo.dblclick();
      await expect(
        page
          .getByTestId('primer-creation-tab')
          .getByRole('button', { name: 'Edit Name', exact: true })
      ).toHaveText('NoGitIdentity');
      await expect(page.getByTestId('primer-sequence-input')).toHaveValue('ACGTTGCAAGTCCTGATCGA');
      expect(JSON.parse(readFileSync(artifactPath, 'utf8')).sequence.bases).toBe(
        'ACGTTGCAAGTCCTGATCGA'
      );
      await expect
        .poll(() =>
          execFileSync('git', ['status', '--porcelain', '--', 'NoGitIdentity.primer.json'], {
            cwd: workspace.dir,
            encoding: 'utf8',
          }).trim()
        )
        .toBe('');
      expect(
        execFileSync(
          'git',
          ['log', '-1', '--format=%an <%ae>', '--', 'NoGitIdentity.primer.json'],
          { cwd: workspace.dir, encoding: 'utf8' }
        ).trim()
      ).toBe('DNAForge <workspace@dnaforge.local>');
      expect(
        readdirSync(workspace.dir).filter((name) => name === 'NoGitIdentity.primer.json')
      ).toHaveLength(1);
      expect(readFileSync(join(workspace.dir, '.git', 'config'), 'utf8')).not.toMatch(
        /name\s*=|email\s*=/
      );
    } finally {
      await electronApp.evaluate((_electron, previous) => {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }, previousEnv);
    }
  });

  test('drawer IDT entry keeps binding geometry and reopens identically on the full primer page', async ({
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
      (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
    });
    await fileTreeItemByName(page, basename(workspace.gbFile)).first().dblclick();
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    const template = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
    const cds = template.annotations?.find((a) => a.type === 'CDS' && a.end - a.start > 50);
    if (!cds) throw new Error('Template needs an overlapping coding feature');
    const bindingStart = cds.start + 15;
    await scrollWrapToPosition(page, bindingStart + 40);
    await page.evaluate(
      ({ id, start }) =>
        (window as unknown as DesktopTestWindow).__test.sequenceSelection[id].setSelection({
          kind: 'range',
          start,
          end: start + 19,
        }),
      { id: documentId, start: bindingStart }
    );
    const point = await wrapNucleotidePoint(page, bindingStart + 10);
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position: point });
    await page.getByRole('menuitem', { name: /Create Forward Primer/ }).click();
    const form = page.getByTestId('primer-creation-form');
    await expect(form).toBeVisible();
    await form.getByTestId('primer-name-input').fill('Drawer_IDT_F1');
    const input = form.getByTestId('primer-sequence-input');
    const bases = template.sequence.slice(bindingStart, bindingStart + 20);
    expect(bases).toMatch(/[a-z]/);
    await expect(input).toHaveValue(bases);
    await input.evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(0, 0));
    await input.press('/');
    await input.pressSequentially('pho');
    await page.getByRole('option', { name: /5′ phosphorylation.*5Phos/i }).click();
    await expect(input).toHaveAttribute('data-oligo-notation', `/5Phos/${bases}`);
    await expect(input).toHaveValue(`*${bases}`);
    await expect(form.getByTestId('primer-length-input')).toHaveValue('20');
    const draft = () =>
      page.evaluate((id) => {
        const previews = (window as unknown as DesktopTestWindow).__sequencePrimerDebug ?? {};
        return (previews[id] ?? (Object.values(previews)[0] as any))?.draftPrimerPreview;
      }, documentId);
    await expect
      .poll(draft)
      .toMatchObject({ start: bindingStart, end: bindingStart + 20, length: 20 });

    await input.fill(`/5Phos/${bases}/3SpC3/`);
    await form.getByRole('button', { name: 'Increase length' }).click();
    await expect
      .poll(draft)
      .toMatchObject({ start: bindingStart, end: bindingStart + 21, length: 21 });
    await expect(input).toHaveAttribute(
      'data-oligo-notation',
      `/5Phos/${bases}${template.sequence[bindingStart + 20]}/3SpC3/`
    );
    await expect(input).toHaveValue(`*${bases}${template.sequence[bindingStart + 20]}*`);
    await form.getByRole('button', { name: 'Decrease length' }).click();
    const notation = `/5Phos/${bases}/3SpC3/`;
    await expect(input).toHaveAttribute('data-oligo-notation', notation);
    await expect(input).toHaveValue(`*${bases}*`);
    await expect
      .poll(draft)
      .toMatchObject({ start: bindingStart, end: bindingStart + 20, length: 20 });

    await input.fill(`${bases}/5Phos/`);
    await expect(form.getByRole('button', { name: 'Save Primer' })).toBeDisabled();
    await expect(form.getByRole('alert')).toContainText('5′ end');
    await input.fill(notation);
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__primerClipboardWrites = [];
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text: string) => {
          (window as unknown as DesktopTestWindow).__primerClipboardWrites.push(text);
        },
      });
    });
    for (const [label, expected] of [
      ['Copy bases', bases],
      ['Copy for IDT', notation],
    ]) {
      await input.click({ button: 'right' });
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      expect(
        await page.evaluate(() =>
          (window as unknown as DesktopTestWindow).__primerClipboardWrites.at(-1)
        )
      ).toBe(expected);
    }
    await form.getByRole('button', { name: 'Save Primer' }).click();
    const artifactPath = join(workspace.dir, 'Drawer_IDT_F1.primer.json');
    await expect.poll(() => existsSync(artifactPath)).toBe(true);
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
    expect(artifact.sequence.bases).toBe(bases);
    expect(artifact.sequence.length).toBe(20);
    expect(artifact.oligo.notation).toBe(notation);
    expect(artifact.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          coordinates: expect.objectContaining({
            start: bindingStart,
            end: bindingStart + 20,
            strand: 1,
          }),
        }),
      ])
    );

    await expect(form).toBeHidden();
    await scrollWrapToPosition(page, bindingStart + 40);
    const primerBand: { current: { position: number; y: number } | null } = { current: null };
    await expect
      .poll(async () => {
        primerBand.current = await page.evaluate(
          ({ start, end }) => {
            const w = window as unknown as DesktopTestWindow;
            const canvas = document.querySelector<HTMLCanvasElement>(
              '[data-testid="sequence-canvas-interactive"]'
            );
            const drawn = w.__canvasLastDrawnRows;
            if (!canvas || !drawn) return null;
            const rect = canvas.getBoundingClientRect();
            for (const row of drawn.rows) {
              const overlapStart = Math.max(start, row.startPos);
              const overlapEnd = Math.min(end, row.endPos);
              const y = row.absoluteSequenceY - drawn.scrollTop - 12;
              if (
                row.hasForwardPrimers &&
                overlapStart < overlapEnd &&
                y > 4 &&
                y < rect.height - 4
              ) {
                return { position: Math.floor((overlapStart + overlapEnd) / 2), y };
              }
            }
            return null;
          },
          { start: bindingStart, end: bindingStart + 20 }
        );
        return primerBand.current;
      })
      .not.toBeNull()
      .catch(async (error) => {
        console.log(
          'PRIMER_CLICK_DIAGNOSTICS',
          await page.evaluate((id) => {
            const w = window as unknown as DesktopTestWindow;
            return JSON.stringify({
              debug: w.__sequencePrimerDebug?.[id],
              drawn: w.__canvasLastDrawnRows,
              anchor: w.__sequenceViewerDiagnostics?.viewportAnchor(),
            });
          }, documentId)
        );
        throw error;
      });

    const basePoint = await wrapNucleotidePoint(page, primerBand.current!.position + 1);
    const primerPoint = { x: basePoint.x, y: primerBand.current!.y };
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position: primerPoint! });
    await expect(page.getByRole('menuitem', { name: 'Copy bases', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^View Structure/ })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Copy for IDT', exact: true })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Copy Sequence', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Copy bases', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as DesktopTestWindow).__primerClipboardWrites.at(-1))
      )
      .toBe(notation);

    let mapPoint: { x: number; y: number } | null = null;
    await expect
      .poll(async () => {
        mapPoint = await page.evaluate((start) => {
          const w = window as unknown as DesktopTestWindow;
          const renderer = w.__webglRenderer;
          const state = w.__webglState;
          const overlay = renderer?.getOverlayRegistry()?.get('primers');
          const path = renderer?.getCurrentPathMapper();
          const canvas = document.querySelector('[data-testid="sequence-minimap"]');
          if (!overlay || !path || !state || !canvas) return null;
          const rect = canvas.getBoundingClientRect();
          const primerAt = (x: number, y: number) => {
            const hit = overlay.hitTest(x, y, path, state);
            return (
              hit?.kind === 'feature' &&
              hit.payload.start === start &&
              hit.payload.end === start + 20
            );
          };
          for (let y = 2; y < state.height; y += 2)
            for (let x = 2; x < state.width; x += 2) {
              if (!primerAt(x, y)) continue;
              const clientX = Math.floor(rect.left + (x * rect.width) / state.width);
              const clientY = Math.floor(rect.top + (y * rect.height) / state.height);
              if (
                primerAt(
                  ((clientX - rect.left) * state.width) / rect.width,
                  ((clientY - rect.top) * state.height) / rect.height
                )
              )
                return { x: clientX - rect.left, y: clientY - rect.top };
            }
          return null;
        }, bindingStart);
        return mapPoint;
      })
      .not.toBeNull();
    await page.getByTestId('sequence-minimap').click({ button: 'right', position: mapPoint! });
    await expect(page.getByRole('menuitem', { name: 'Copy bases', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Copy Sequence', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^View Structure/ })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Copy for IDT', exact: true })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Copy bases', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as DesktopTestWindow).__primerClipboardWrites.at(-1))
      )
      .toBe(notation);
    await page.getByTestId('sequence-minimap').click({ button: 'right', position: mapPoint! });
    await expect(page.getByRole('menuitem', { name: /^Open primer/ })).toBeVisible();
    await page.getByRole('menuitem', { name: /^Edit binding site/ }).click();
    const bindingEditor = page.getByTestId('primer-binding-editor');
    await expect(bindingEditor.getByRole('button', { name: 'Save binding site' })).toBeEnabled();
    await expect(bindingEditor.getByRole('textbox', { name: '3′ binding position' })).toHaveValue(
      String(bindingStart + 20)
    );
    const beforeBindingEdit = JSON.parse(readFileSync(artifactPath, 'utf8'));
    await bindingEditor.getByRole('button', { name: 'Increase binding position' }).click();
    await bindingEditor.getByRole('button', { name: 'Save binding site' }).click();
    await expect(bindingEditor).toBeHidden();
    const afterBindingEdit = JSON.parse(readFileSync(artifactPath, 'utf8'));
    expect(afterBindingEdit.sequence).toEqual(beforeBindingEdit.sequence);
    expect(afterBindingEdit.oligo).toEqual(beforeBindingEdit.oligo);
    expect(afterBindingEdit.bindings[0].id).toBe(beforeBindingEdit.bindings[0].id);
    expect(afterBindingEdit.bindings[0].coordinates).toMatchObject({
      start: bindingStart + 1,
      end: bindingStart + 21,
      strand: 1,
    });
    expect(errors).toEqual([]);
    page = await relaunchElectron(workspace.dir);
    await fileTreeItemByName(page, basename(artifactPath)).dblclick();
    const fullPage = page.locator('[data-testid="primer-creation-tab"]:visible');
    await expect(fullPage.getByTestId('primer-sequence-input')).toHaveAttribute(
      'data-oligo-notation',
      notation
    );
    await expect(fullPage.getByTestId('primer-sequence-input')).toHaveValue(`*${bases}*`);
  });

  test('existing primer schema fields edit and survive a restart without Add field', async ({
    page,
    workspace,
    relaunchElectron,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const artifactPath = await createGuideOligo(
      page,
      workspace.dir,
      'DNA oligos',
      'Schema_metadata_F1',
      'ACGTTGCAAGTCCTGATCGA'
    );
    const initial = JSON.parse(readFileSync(artifactPath, 'utf8'));
    expect(initial.entity.fields).toEqual({});

    await fileTreeItemByName(page, basename(artifactPath)).dblclick();
    const tab = page.locator('[data-testid="primer-creation-tab"]:visible');
    await expect(tab.getByLabel('Add schema field')).toHaveCount(0);
    const metadata = tab.getByTestId('entity-details-panel');
    const save = metadata.getByRole('button', { name: 'Update entity', exact: true });
    await expect(metadata).toHaveAttribute('data-editing', 'false');
    await metadata.getByRole('button', { name: 'Edit Notes', exact: true }).click();
    const draftNotes = metadata.getByRole('textbox', { name: 'Notes', exact: true });
    await draftNotes.fill('Temporary draft');
    await expect(save).toBeEnabled();
    await draftNotes.fill('');
    await expect(save).toBeDisabled();
    await draftNotes.press('Escape');
    for (const label of ['Vendor', 'Purification', 'Notes']) {
      await expect(tab.getByRole('button', { name: `Edit ${label}`, exact: true })).toHaveText('-');
    }
    for (const [label, value] of [
      ['Vendor', 'IDT'],
      ['Purification', 'HPLC'],
      ['Notes', 'Primer pane metadata round trip'],
    ]) {
      await tab.getByRole('button', { name: `Edit ${label}`, exact: true }).click();
      await tab.getByRole('textbox', { name: label, exact: true }).fill(value);
      await tab.getByRole('textbox', { name: label, exact: true }).press('Tab');
    }
    await tab.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect(tab.getByTestId('entity-details-panel')).toHaveAttribute('data-editing', 'false');
    await expect
      .poll(() => JSON.parse(readFileSync(artifactPath, 'utf8')).entity.fields)
      .toEqual({ vendor: 'IDT', purification: 'HPLC', notes: 'Primer pane metadata round trip' });

    expect(JSON.parse(readFileSync(artifactPath, 'utf8')).metadata.notes).toBe(
      'Primer pane metadata round trip'
    );
    expect(failures).toEqual([]);
    page = await relaunchElectron(workspace.dir);
    const reopenedFailures = collectLimsRuntimeFailures(page);
    await fileTreeItemByName(page, basename(artifactPath)).dblclick();
    const reopened = page.locator('[data-testid="primer-creation-tab"]:visible');
    await expect(reopened.getByRole('button', { name: 'Edit Vendor', exact: true })).toHaveText(
      'IDT'
    );
    await expect(
      reopened.getByRole('button', { name: 'Edit Purification', exact: true })
    ).toHaveText('HPLC');
    await expect(reopened.getByRole('button', { name: 'Edit Notes', exact: true })).toHaveText(
      'Primer pane metadata round trip'
    );
    await expect(reopened.getByLabel('Add schema field')).toHaveCount(0);
    await expect(reopened.getByTestId('entity-details-panel')).toHaveAttribute(
      'data-editing',
      'false'
    );
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.getByTestId('lims-registry-search').fill('Schema_metadata_F1');
    await page.getByTestId(`lims-registry-row-${initial.id}`).click();
    const preview = page.getByTestId('lims-registry-preview');
    await expect(preview).toContainText('Primer pane metadata round trip');
    await preview.getByRole('button', { name: 'Edit Notes', exact: true }).click();
    const previewNotes = preview.getByRole('textbox', { name: 'Notes', exact: true });
    await expect(previewNotes).toHaveValue('Primer pane metadata round trip');
    await previewNotes.fill('');
    await previewNotes.press('Tab');
    const previewSave = preview.getByRole('button', { name: 'Update entity', exact: true });
    await expect(previewSave).toBeEnabled();
    await previewSave.click();
    await expect
      .poll(() => {
        const saved = JSON.parse(readFileSync(artifactPath, 'utf8'));
        return { notes: saved.metadata.notes, fields: saved.entity.fields };
      })
      .toEqual({ notes: null, fields: { vendor: 'IDT', purification: 'HPLC' } });
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const registry = await window.electronAPI.lims.queryEntities({ id });
          const legacy = await window.electronAPI.db.select(
            'SELECT notes FROM primers WHERE id = ?',
            [id]
          );
          return { registry: registry[0]?.fields.notes ?? null, legacy: legacy[0]?.notes };
        }, initial.id)
      )
      .toEqual({ registry: null, legacy: null });
    await expect(preview.getByTestId('entity-details-panel')).toHaveAttribute(
      'data-editing',
      'false'
    );
    await expect(page.getByTestId('primer-form-error')).toHaveCount(0);
    expect(reopenedFailures).toEqual([]);
  });

  test('follows the documented plain DNA, 5Phos DNA, and plain RNA restart journey', async ({
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(120_000);
    const cases = [
      {
        kind: 'DNA oligos' as const,
        name: 'Docs_primer_02',
        created: 'ACGTTGCAAGTCCTGATCGA',
        editedName: 'Docs_primer_02_edited',
        edited: 'ACGTTGCAAGTCCTGATCGAGG',
        editedDisplay: 'ACGTTGCAAGTCCTGATCGAGG',
      },
      {
        kind: 'DNA oligos' as const,
        name: 'Docs_5Phos_01',
        created: '/5Phos/AGCTTCGATGACCTAGGTCA',
        editedName: 'Docs_5Phos_01_edited',
        edited: '/5Phos/AGCTTCGATGACCTAGGTCAGG',
        editedDisplay: '*AGCTTCGATGACCTAGGTCAGG',
      },
      {
        kind: 'RNA oligos' as const,
        name: 'Docs_RNA_01',
        created: 'ACGUUGCAAGUCCUGAUCGA',
        editedName: 'Docs_RNA_01_edited',
        edited: 'ACGUUGCAAGUCCUGAUCGAGG',
        editedDisplay: 'ACGUUGCAAGUCCUGAUCGAGG',
      },
    ];

    const saved: Array<
      (typeof cases)[number] & { artifactPath: string; id: string; naturalSequence: string }
    > = [];
    for (const example of cases) {
      const artifactPath = await createGuideOligo(
        page,
        workspace.dir,
        example.kind,
        example.name,
        example.created
      );
      const edited = await editGuideOligo(
        page,
        artifactPath,
        example.name,
        example.editedName,
        example.edited
      );
      saved.push({ ...example, artifactPath, ...edited });
    }

    page = await relaunchElectron(workspace.dir);
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    for (const example of saved) {
      await page.getByTestId('lims-registry-search').fill(example.editedName);
      await page.getByTestId(`lims-registry-row-${example.id}`).click();
      const preview = page.getByTestId('lims-registry-preview');
      await expect(preview).toContainText(example.editedName);
      await expect(preview).toContainText(example.naturalSequence);
    }

    await page.getByTestId('files-button').click();
    for (const example of saved) {
      await fileTreeItemByName(page, basename(example.artifactPath)).dblclick();
      const tab = page.locator('[data-testid="primer-creation-tab"]:visible');
      await expect(tab.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
        example.editedName
      );
      await expect(tab.getByTestId('primer-sequence-input')).toHaveAttribute(
        'data-oligo-notation',
        example.edited
      );
      await expect(tab.getByTestId('primer-sequence-input')).toHaveValue(example.editedDisplay);
      if (example.kind === 'RNA oligos') {
        await expect(tab.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
        await expect(tab.getByTestId('primer-tm-model-inline')).toHaveCount(0);
      }
    }
  });

  standaloneGenBankTest(
    'writes one authoritative unbound primer and projects it without a loaded sequence',
    async ({ page, electronApp, workspace }) => {
      test.setTimeout(60_000);
      const name = 'Standalone_F1';
      const sequence = 'ATCGATCGATCGATCGATCG';
      const idtNotation = `/5Phos/${sequence.slice(0, 3)}+G${sequence.slice(4)}/3SpC3/`;
      const artifactPath = join(workspace.dir, `${name}.primer.json`);
      const headBefore = workspace.git('rev-parse HEAD');
      const consoleErrors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });

      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'DNA oligos' }).click();
      await page
        .getByRole('menu', { name: 'DNA oligos actions' })
        .getByRole('menuitem', { name: 'Create' })
        .click();

      await expect(page.getByTestId('entity-creation-dialog')).toHaveCount(0);
      const creationTab = page.getByTestId('primer-creation-tab');
      await expect(creationTab).toBeVisible();
      await expect(creationTab.getByTestId('primer-creation-form')).toBeVisible();
      await expect(creationTab.getByText('→ Forward')).toHaveCount(0);
      await expect(creationTab.getByText('← Reverse')).toHaveCount(0);
      await expect(creationTab.getByTestId('primer-sequence-input')).toHaveAttribute(
        'wrap',
        'soft'
      );
      await expect(creationTab.getByTestId('primer-sequence-input')).toHaveAttribute(
        'placeholder',
        'Type or paste bases · / for modifications'
      );
      await page.getByTestId('primer-name-input').fill(name);
      const sequenceInput = creationTab.getByTestId('primer-sequence-input');

      for (const value of ['m', 'ma', 'mc', 'mg', 'mt']) {
        await sequenceInput.fill(value);
        await expect(sequenceInput, value).not.toHaveAttribute('aria-invalid');
        const highlighted = creationTab.getByTestId('primer-sequence-highlight');
        await expect(highlighted.locator('[data-oligo-run="invalid"]'), value).toHaveCount(0);
        await expect(highlighted.locator('[data-oligo-run="degenerate-base"]'), value).toHaveText(
          'm'
        );
      }

      await sequenceInput.fill('TU');
      await expect(sequenceInput).toHaveAttribute('aria-invalid', 'true');
      await expect(
        creationTab.getByTestId('primer-sequence-highlight').locator('[data-oligo-run="invalid"]')
      ).toHaveText('U');

      await sequenceInput.fill('AC/spacer');
      const modificationPicker = page.getByTestId('primer-modification-picker');
      await expect(
        modificationPicker.getByRole('link', { name: /browse the IDT modification catalog/i })
      ).toHaveAttribute('href', 'https://www.idtdna.com/site/catalog/modifications');
      await expect(
        modificationPicker.getByRole('option', { name: /5′ Spacer 18.*5Sp18/i })
      ).toBeVisible();
      await expect(
        modificationPicker.getByRole('option', { name: /Internal Spacer 18.*iSp18/i })
      ).toBeVisible();
      await expect(
        modificationPicker.getByRole('option', { name: /3′ Spacer 18.*3Sp18/i })
      ).toBeVisible();
      await modificationPicker.getByRole('option', { name: /Internal Spacer 18.*iSp18/i }).click();
      await expect(sequenceInput).toHaveAttribute('data-oligo-notation', 'AC/iSp18/');
      await expect(sequenceInput).toHaveValue('AC*');
      await expect(creationTab.getByRole('button', { name: 'Save Primer' })).toBeDisabled();
      await expect(creationTab.getByTestId('primer-form-error')).toContainText('between two bases');
      await sequenceInput.press('G');
      await expect(sequenceInput).toHaveAttribute('data-oligo-notation', 'AC/iSp18/G');
      await expect(sequenceInput).toHaveValue('AC*G');
      await expect(creationTab.getByRole('button', { name: 'Save Primer' })).toBeEnabled();

      await sequenceInput.fill('/');
      await expect(modificationPicker).toBeVisible();
      await sequenceInput.press('ArrowLeft');
      await expect(modificationPicker).toHaveCount(0);
      await sequenceInput.fill('');
      await sequenceInput.fill('/');
      await modificationPicker.getByRole('option', { name: /5′ Spacer 18.*5Sp18/i }).hover();
      const modificationPreview = modificationPicker.getByTestId('primer-modification-preview');
      await expect(modificationPreview).toContainText('5′ Spacer 18');
      await expect(modificationPreview.getByTestId('primer-modification-facts')).toContainText(
        '344.3 g/mol'
      );
      await expect(modificationPreview.locator('img')).toHaveCount(0);
      await expect(
        modificationPicker.getByTestId('primer-modification-product-link')
      ).toHaveAttribute('href', 'https://www.idtdna.com/site/Catalog/Modifications/Product/1086');

      await sequenceInput.fill('AC/iSuper-dG');
      const uncommonModification = modificationPicker.getByRole('option', {
        name: /Internal Super G.*iSuper-dG/i,
      });
      await uncommonModification.hover();
      await expect(modificationPreview.getByTestId('primer-modification-facts')).toContainText(
        '329.2 g/mol'
      );
      await uncommonModification.click();
      await expect(sequenceInput).toHaveAttribute('data-oligo-notation', 'AC/iSuper-dG/');
      await expect(sequenceInput).toHaveValue('ACG');
      await sequenceInput.press('T');
      await expect(sequenceInput).not.toHaveAttribute('aria-invalid');

      await sequenceInput.fill('/NotARealMod/ACGT');
      const unknownModification = creationTab.locator('[data-oligo-status="unknown-modification"]');
      await expect(unknownModification).toHaveClass(/bg-error\/10/);
      await unknownModification.hover();
      await expect(page.getByRole('tooltip')).toContainText('Not recognized by IDT');

      await sequenceInput.fill('A/5BiodT/CG');
      const invalidPositionModification = creationTab.locator('[data-vendor-code="5BiodT"]');
      await expect(invalidPositionModification).toHaveAttribute('data-oligo-error', 'true');
      await expect(invalidPositionModification).toHaveAttribute(
        'data-oligo-status',
        'incompatible-position'
      );
      await expect(invalidPositionModification).toHaveClass(/bg-warning\/15/);
      await invalidPositionModification.hover();
      await expect(page.getByRole('tooltip')).toContainText('Recognized by IDT, wrong position');
      await expect(creationTab.getByRole('button', { name: 'Save Primer' })).toBeDisabled();
      await expect(creationTab.getByTestId('primer-form-error')).toContainText(
        '/5BiodT/ can only be used at the 5′ end'
      );

      await sequenceInput.fill(idtNotation);
      const highlightedSequence = creationTab.getByTestId('primer-sequence-highlight');
      await expect(sequenceInput).toHaveAttribute('data-oligo-notation', idtNotation);
      await expect(highlightedSequence.locator('[data-oligo-run="modification"]')).toHaveText([
        '*',
        'G',
        '*',
      ]);

      await highlightedSequence.locator('[data-vendor-code="3SpC3"]').hover();
      await expect(page.getByTestId('primer-modification-token-preview')).toContainText(
        '138.1 g/mol'
      );
      await expect(
        page.getByTestId('primer-modification-token-preview').locator('img')
      ).toHaveCount(0);
      await expect(page.getByTestId('primer-modification-token-product-link')).toHaveAttribute(
        'href',
        'https://www.idtdna.com/site/Catalog/Modifications/Product/1165'
      );
      await highlightedSequence.locator('[data-vendor-code="5Phos"]').click();
      await expect(modificationPicker).toBeVisible();
      await expect(page.getByTestId('primer-modification-token-preview')).toHaveCount(0);
      await highlightedSequence.locator('[data-vendor-code="3SpC3"]').hover({ force: true });
      await expect(page.getByTestId('primer-modification-token-preview')).toHaveCount(0);
      await modificationPicker.getByRole('option', { name: /5′ Spacer 18.*5Sp18/i }).click();
      await expect(creationTab.getByTestId('primer-sequence-input')).toHaveAttribute(
        'data-oligo-notation',
        idtNotation.replace('/5Phos/', '/5Sp18/')
      );
      await expect(creationTab.getByTestId('primer-sequence-input')).toHaveValue(`*${sequence}*`);
      await creationTab.getByTestId('primer-sequence-input').fill(idtNotation);
      await page.getByRole('button', { name: 'Save Primer' }).click();

      await expect(creationTab).toHaveCount(0, { timeout: 20_000 });
      await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);

      const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
        id: string;
        artifactRevision: number;
        name: string;
        sequence: { bases: string };
        oligo: {
          vendor: string;
          notation: string;
          modifications: Array<{ vendorCode: string; placement: string }>;
        };
        registry: { entityId: string; kind: string };
        entity: {
          schema: { schemaId: string; schemaRevisionId: string; baseKind: string };
          fields: Record<string, unknown>;
        };
        metadata: { application: string | null; notes: string | null };
        bindings: unknown[];
      };
      expect(artifact).toMatchObject({
        name,
        artifactRevision: 1,
        sequence: { bases: sequence },
        oligo: {
          vendor: 'idt',
          notation: idtNotation,
          modifications: [
            expect.objectContaining({ vendorCode: '5Phos', placement: 'five-prime' }),
            expect.objectContaining({ vendorCode: '+G', placement: 'internal' }),
            expect.objectContaining({ vendorCode: '3SpC3', placement: 'three-prime' }),
          ],
        },
        registry: { entityId: artifact.id, kind: 'oligo' },
        entity: {
          schema: {
            schemaId: 'schema-entity-oligo',
            schemaRevisionId: 'schema-entity-oligo-v1',
            baseKind: 'primer',
          },
          fields: {},
        },
        metadata: { application: null, notes: null },
        bindings: [],
      });

      const projections = await page.evaluate(async (entityId) => {
        const api = window.electronAPI;
        const registryRows = await api.lims.queryEntities({ id: entityId });
        const primerRows = await api.db.select(
          'SELECT id, vendor, modifications FROM primers WHERE id = ?',
          [entityId]
        );
        const bindingRows = await api.db.select(
          'SELECT id FROM primer_bindings WHERE primer_id = ?',
          [entityId]
        );
        return {
          registry: registryRows.length,
          primer: primerRows[0] ?? null,
          bindings: bindingRows.length,
        };
      }, artifact.id);
      expect(projections).toEqual({
        registry: 1,
        primer: { id: artifact.id, vendor: 'idt', modifications: idtNotation },
        bindings: 0,
      });

      expect(workspace.git('rev-parse HEAD')).not.toBe(headBefore);
      expect(workspace.git(`log -1 --format=%s -- ${name}.primer.json`)).toBe(`Add primer ${name}`);
      expect(workspace.git('status --porcelain')).toBe('');
      await expect(fileTreeItemByName(page, basename(artifactPath))).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByTestId('primer-form-error')).toHaveCount(0);
      expect(consoleErrors).toEqual([]);

      await fileTreeItemByName(page, basename(artifactPath)).dblclick();
      const editTab = page.getByTestId('primer-creation-tab');
      await expect(editTab).toBeVisible();
      const editSequenceInput = editTab.getByTestId('primer-sequence-input');
      await expect(editSequenceInput).toHaveAttribute('data-oligo-notation', idtNotation);
      await expect(editSequenceInput).toHaveValue(`*${sequence}*`);
      await expect(editTab.getByTestId('entity-details-panel')).toHaveAttribute(
        'data-editing',
        'false'
      );

      await editSequenceInput.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Copy for IDT' }).click();
      await expect.poll(clipboardText(electronApp)).toBe(idtNotation);

      const updatedNotation = `/5Phos/${sequence.slice(0, 8)}/iSp18/${sequence.slice(8)}/3Sp18/`;
      await editSequenceInput.fill(updatedNotation);
      await editTab.getByRole('button', { name: 'Update entity', exact: true }).click();
      await expect
        .poll(() => {
          const updated = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
            artifactRevision: number;
            id: string;
            sequence: { bases: string };
            oligo?: { notation: string };
          };
          return {
            artifactRevision: updated.artifactRevision,
            id: updated.id,
            bases: updated.sequence.bases,
            notation: updated.oligo?.notation,
          };
        })
        .toEqual({
          artifactRevision: 2,
          id: artifact.id,
          bases: sequence,
          notation: updatedNotation,
        });
      await expect
        .poll(() =>
          page.evaluate(async (entityId) => {
            const rows = await window.electronAPI.db.select(
              'SELECT vendor, modifications FROM primers WHERE id = ?',
              [entityId]
            );
            return rows[0] ?? null;
          }, artifact.id)
        )
        .toEqual({ vendor: 'idt', modifications: updatedNotation });
      await expect(editTab.getByTestId('primer-sequence-input')).toHaveAttribute(
        'data-oligo-notation',
        updatedNotation
      );
      await expect(editTab.getByTestId('primer-sequence-input')).toHaveValue(
        `*${sequence.slice(0, 8)}*${sequence.slice(8)}*`
      );
      expect(readdirSync(workspace.dir).filter((entry) => entry.endsWith('.primer.json'))).toEqual([
        `${name}.primer.json`,
      ]);
      await expect(editTab.getByTestId('entity-details-panel')).toHaveAttribute(
        'data-editing',
        'false',
        { timeout: 20_000 }
      );
      expect(workspace.git('status --porcelain')).toBe('');
      expect(workspace.git(`log -1 --format=%s -- ${name}.primer.json`)).toBe(
        `Update primer ${name}`
      );
      await expect(page.getByTestId('primer-form-error')).toHaveCount(0);
      expect(consoleErrors).toEqual([]);
    }
  );

  standaloneGenBankTest(
    'round-trips an RNA oligo with exact IDT notation through artifact and clipboard',
    async ({ page, electronApp, workspace }) => {
      test.setTimeout(60_000);
      const name = 'RNA_Order_1';
      const naturalSequence = 'AUCUGAUCGAUCG';
      const idtNotation = '/5Phos/rArUmC/i2FU/rGrArUrCrGrArUrCrG/3SpC3/';
      const artifactPath = join(workspace.dir, `${name}.primer.json`);

      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'RNA oligos' }).click();
      await page
        .getByRole('menu', { name: 'RNA oligos actions' })
        .getByRole('menuitem', { name: 'Create' })
        .click();

      const creationTab = page.getByTestId('primer-creation-tab');
      await expect(creationTab.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
      await expect(creationTab.getByTestId('primer-order-type-dna')).toHaveCount(0);
      await expect(creationTab.getByTestId('primer-order-type-rna')).toHaveCount(0);
      await creationTab.getByTestId('primer-name-input').fill(name);
      const sequenceInput = creationTab.getByTestId('primer-sequence-input');
      await expect(sequenceInput).toHaveAttribute(
        'placeholder',
        'Type or paste bases · / for modifications'
      );
      await sequenceInput.fill('UT');
      await expect(sequenceInput).not.toHaveAttribute('aria-invalid');
      const highlightedSequence = creationTab.getByTestId('primer-sequence-highlight');
      await expect(highlightedSequence.locator('[data-oligo-run="rna-base"]')).toHaveText('U');
      const alternatePolymerBase = highlightedSequence.locator(
        '[data-oligo-run="alternate-polymer-base"]'
      );
      await expect(alternatePolymerBase).toHaveText('T');
      await expect(alternatePolymerBase).toHaveAttribute('data-oligo-visual-state', 'special-base');
      await expect(alternatePolymerBase).toHaveClass(/text-oligo-special/);
      await expect(alternatePolymerBase).not.toHaveClass(/text-warning/);
      await sequenceInput.fill('/55HydMe');
      const modificationPicker = page.getByTestId('primer-modification-picker');
      await expect(
        modificationPicker.getByRole('option', { name: /Hydroxymethyl dC.*55HydMe-dC/i })
      ).toHaveCount(0);
      await sequenceInput.fill('/5IRD700');
      await expect(
        modificationPicker.getByRole('option', { name: /IRDye.*700.*5IRD700/i })
      ).toHaveCount(0);
      await sequenceInput.fill('/i2F');
      await expect(
        modificationPicker.getByRole('option', { name: /Fluoro U.*i2FU/i })
      ).toBeVisible();

      await sequenceInput.fill('ACGU');
      await sequenceInput.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Copy for IDT' }).click();
      await expect.poll(clipboardText(electronApp)).toBe('rArCrGrU');

      await sequenceInput.fill(idtNotation);
      await expect(sequenceInput).not.toHaveAttribute('aria-invalid');
      await expect(
        creationTab
          .getByTestId('primer-sequence-highlight')
          .locator('[data-oligo-run="two-prime-o-methyl-base"]')
      ).toHaveText('C');
      await expect(
        creationTab
          .getByTestId('primer-sequence-highlight')
          .locator('[data-oligo-run="two-prime-o-methyl-base"]')
      ).toHaveAttribute('title', '2′-O-methyl C (mC)');
      await expect(sequenceInput).toHaveAttribute('data-oligo-notation', idtNotation);
      await expect(sequenceInput).toHaveValue(`*${naturalSequence}*`);
      await creationTab.getByRole('button', { name: 'Save Primer' }).click();

      await expect(creationTab).toHaveCount(0, { timeout: 20_000 });
      await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);
      const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
        id: string;
        sequence: { bases: string };
        oligo: {
          vendor: string;
          orderType?: string;
          notation: string;
          modifications: Array<{ vendorCode: string; naturalBase?: string }>;
        };
        registry: { kind: string };
        entity: {
          schema: { schemaId: string; schemaRevisionId: string; name: string };
        };
        computed: { tmC: number | null; tmCalculation?: unknown };
        bindings: unknown[];
      };
      expect(artifact).toMatchObject({
        sequence: { bases: naturalSequence },
        oligo: { vendor: 'idt', orderType: 'rna', notation: idtNotation },
        registry: { kind: 'rna_oligo' },
        entity: {
          schema: {
            schemaId: 'schema-entity-rna_oligo',
            schemaRevisionId: 'schema-entity-rna_oligo-v1',
            name: 'rna_oligo',
          },
        },
        computed: { tmC: null },
        bindings: [],
      });
      expect(artifact.computed.tmCalculation).toBeUndefined();
      expect(artifact.oligo.modifications).toContainEqual(
        expect.objectContaining({ vendorCode: 'i2FU', naturalBase: 'U' })
      );
      const registryProjection = await page.evaluate(async (entityId) => {
        const rows = await window.electronAPI.lims.queryEntities({ id: entityId });
        return rows[0] ?? null;
      }, artifact.id);
      expect(registryProjection).toMatchObject({
        kind: 'rna_oligo',
        fields: {
          use: 'primer',
          sequence: { mode: 'inline', bases: naturalSequence },
        },
      });
      const legacyProjection = await page.evaluate(async (entityId) => {
        const rows = await window.electronAPI.db.select(
          'SELECT vendor, modifications, origin_details FROM primers WHERE id = ?',
          [entityId]
        );
        return rows[0] ?? null;
      }, artifact.id);
      expect(legacyProjection).toMatchObject({
        vendor: 'idt',
        modifications: idtNotation,
      });
      if (!legacyProjection || typeof legacyProjection.origin_details !== 'string') {
        throw new Error('RNA oligo legacy projection is missing its order-type metadata.');
      }
      expect(JSON.parse(legacyProjection.origin_details)).toMatchObject({
        authority: 'primer_artifact',
        oligoOrderType: 'rna',
      });

      await fileTreeItemByName(page, basename(artifactPath)).dblclick();
      const editTab = page.getByTestId('primer-creation-tab');
      await expect(editTab.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
      await expect(editTab.getByTestId('primer-order-type-rna')).toHaveCount(0);
      const editSequenceInput = editTab.getByTestId('primer-sequence-input');
      await expect(editSequenceInput).toHaveAttribute('data-oligo-notation', idtNotation);
      await expect(editSequenceInput).toHaveValue(`*${naturalSequence}*`);
      await editSequenceInput.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Copy for IDT' }).click();
      await expect.poll(clipboardText(electronApp)).toBe(idtNotation);

      await editSequenceInput.click({ button: 'right' });
      const copyMenu = page.getByRole('menu', { name: 'Primer copy options' });
      await expect(copyMenu.getByRole('menuitem')).toHaveCount(2);
      await expect(copyMenu.getByRole('menuitem', { name: 'Copy for IDT' })).toBeVisible();
      await copyMenu.getByRole('menuitem', { name: 'Copy bases' }).click();
      await expect.poll(clipboardText(electronApp)).toBe(naturalSequence);
      expect(workspace.git('status --porcelain')).toBe('');
    }
  );

  test('saves a primer-derived custom schema and its fields through the same tab', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(60_000);
    const name = 'qPCR_F1';
    const artifactPath = join(workspace.dir, `${name}.primer.json`);
    await page.evaluate(async () => {
      await window.electronAPI.lims.defineSchema({
        id: 'schema-qpcr-primer',
        kind: 'entity',
        name: 'qpcr_primer',
        baseKind: 'primer',
        displayName: 'qPCR primer',
        description: 'Primer with assay identity',
        fields: [
          { key: 'sequence', label: 'Sequence', type: 'dna_sequence', required: true },
          { key: 'use', label: 'Use', type: 'enum', enumOptions: ['primer'] },
          { key: 'assayId', label: 'Assay ID', type: 'text', required: true },
        ],
        actor: 'e2e',
      });
    });

    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA oligos' }).click();
    await page
      .getByRole('menu', { name: 'DNA oligos actions' })
      .getByRole('menuitem', { name: 'Create' })
      .click();

    await page.getByTestId('primer-schema-select').click();
    await page.getByRole('option', { name: 'qPCR primer' }).click();
    await page.getByTestId('entity-schema-field-assayId').fill('ASSAY-42');
    await page.getByTestId('primer-sequence-input').fill('ATCGATCGATCGATCGATCG');
    await page.getByTestId('primer-name-input').fill(name);
    await page.getByRole('button', { name: 'Save Primer' }).click();

    await expect(page.getByTestId('primer-creation-tab')).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
      id: string;
      entity: {
        schema: { schemaId: string; schemaRevisionId: string; name: string; baseKind: string };
        fields: Record<string, unknown>;
      };
    };
    expect(artifact.entity).toEqual({
      schema: expect.objectContaining({
        schemaId: 'schema-qpcr-primer',
        schemaRevisionId: 'schema-qpcr-primer-v1',
        name: 'qpcr_primer',
        baseKind: 'primer',
      }),
      fields: { assayId: 'ASSAY-42' },
    });
    const projection = await page.evaluate(async (entityId) => {
      const rows = await window.electronAPI.lims.queryEntities({ id: entityId });
      return rows[0];
    }, artifact.id);
    expect(projection).toMatchObject({
      kind: 'qpcr_primer',
      schemaRevisionId: 'schema-qpcr-primer-v1',
      fields: { assayId: 'ASSAY-42', use: 'primer' },
    });
  });

  test('requires explicit confirmation before adding chemistry to an attached primer', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const target = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
    await fileTreeItemByName(page, basename(workspace.gbFile)).first().dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 20_000 });
    const targetDocumentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    const targetSequenceId = await sequenceIdForPath(page, workspace.gbFile);
    const name = 'Attached_modified_F1';
    const naturalSequence = target.sequence.slice(30, 50).toUpperCase();
    const seeded = await page.evaluate(
      async (input) =>
        (
          window as unknown as {
            __test: {
              seedBoundPrimerArtifact(seed: typeof input): Promise<{
                primerId: string;
                artifactPath: string;
              }>;
            };
          }
        ).__test.seedBoundPrimerArtifact(input),
      {
        workspaceRoot: workspace.dir,
        name,
        sequence: naturalSequence,
        targetFilePath: workspace.gbFile,
        targetDocumentId,
        targetLength: target.sequence.length,
        targetTopology: target.circular ? ('circular' as const) : ('linear' as const),
        bindingSequenceId: targetSequenceId,
        bindingStart: 30,
        bindingEnd: 50,
        bindingStrand: 1 as const,
      }
    );
    await page.evaluate(
      ({ workspaceRoot, artifactPath }) => {
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', {
            detail: { workspaceRoot, revealPath: artifactPath },
          })
        );
      },
      { workspaceRoot: workspace.dir, artifactPath: seeded.artifactPath }
    );

    await fileTreeItemByName(page, basename(seeded.artifactPath)).dblclick();
    const tab = page.getByTestId('primer-creation-tab');
    const input = tab.getByTestId('primer-sequence-input');
    await expect(input).toHaveValue(naturalSequence);
    const modifiedNotation = `/5Phos/${naturalSequence}`;
    await input.fill(modifiedNotation);
    await tab.getByRole('button', { name: 'Update entity', exact: true }).click();

    const dialog = page.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Update an attached primer?');
    await expect(dialog).toContainText('1 sequence');
    await expect(dialog).toContainText('1 binding site on 1 sequence');
    await expect(dialog).toContainText('updates the shared primer used at these sites');
    await page.getByTestId('confirm-dialog-cancel').click();
    expect(
      (JSON.parse(readFileSync(seeded.artifactPath, 'utf8')) as { artifactRevision: number })
        .artifactRevision
    ).toBe(1);
    await expect(input).toHaveAttribute('data-oligo-notation', modifiedNotation);
    await expect(input).toHaveValue(`*${naturalSequence}`);

    await tab.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect(dialog).toBeVisible();
    await page.getByTestId('confirm-dialog-confirm').click();
    await expect(tab.getByTestId('entity-details-panel')).toHaveAttribute('data-editing', 'false');
    await expect
      .poll(() => {
        const artifact = JSON.parse(readFileSync(seeded.artifactPath, 'utf8')) as {
          artifactRevision: number;
          id: string;
          sequence: { bases: string };
          oligo?: { notation: string };
          bindings: Array<{ id: string; alignment?: unknown }>;
        };
        return {
          revision: artifact.artifactRevision,
          id: artifact.id,
          bases: artifact.sequence.bases,
          notation: artifact.oligo?.notation,
          bindingCount: artifact.bindings.length,
          alignment: artifact.bindings[0]?.alignment,
        };
      })
      .toEqual({
        revision: 2,
        id: seeded.primerId,
        bases: naturalSequence,
        notation: modifiedNotation,
        bindingCount: 1,
        alignment: undefined,
      });
    expect(workspace.git('status --porcelain')).toBe('');
    await expect(page.getByTestId('primer-form-error')).toHaveCount(0);
  });
});
