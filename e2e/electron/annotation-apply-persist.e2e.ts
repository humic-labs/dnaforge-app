// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'fs';
import { basename } from 'path';
import type { AnnotationFeature, AnnotationRequest } from '@waypoint/api-client';
import { parseGenBankFull, serializeSequenceForInPlaceSave } from '@waypoint/sequence-utils';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';
import { userMessage } from '../../packages/core/user-messages/src/index';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.use({ sidecarOwnership: 'electron' });

const MARKER_CDS = 'E2E805_marker_cds';
const MARKER_PROMOTER = 'E2E805_marker_prom';

const PLANNOTATE_RESPONSE = {
  sequence_length: 2686,
  features: [
    {
      name: MARKER_CDS,
      start: 50,
      end: 250,
      strand: 1,
      identity: 100,
      coverage: 100,
      fragment: false,
      type: 'CDS',
      description: 'synthetic test CDS (E2E-805)',
      ref_start: 1,
      ref_end: 200,
      ref_length: 200,
      db_source: 'protein',
    },
    {
      name: MARKER_PROMOTER,
      start: 300,
      end: 360,
      strand: 1,
      identity: 100,
      coverage: 100,
      fragment: false,
      type: 'promoter',
      description: 'synthetic test promoter (E2E-805)',
      ref_start: 1,
      ref_end: 60,
      ref_length: 60,
      db_source: 'nucleotide',
    },
  ],
};

async function stubAnnotationResponse(
  page: Page,
  body: unknown,
  options: { holdResult?: boolean } = {}
): Promise<void> {
  if (body && typeof body === 'object' && 'features' in body && Array.isArray(body.features)) {
    const features = body.features as AnnotationFeature[];
    await page.exposeFunction('__recordedAnnotationFixture', (request: AnnotationRequest) =>
      recordedAnnotationReceipt({
        request: { ...request, linear: request.linear ?? false },
        features,
      })
    );
    await page.evaluate((holdResult) => {
      const realFetch = window.fetch.bind(window);
      const control = window as typeof window & {
        __annotationResultRequestWaiting?: boolean;
        __releaseAnnotationResult?: () => void;
      };
      let releaseResult = () => {};
      const resultGate = new Promise<void>((resolve) => {
        releaseResult = resolve;
      });
      control.__annotationResultRequestWaiting = false;
      control.__releaseAnnotationResult = releaseResult;
      let recordedOperationId: string | null = null;
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        const path = new URL(url, window.location.href).pathname;
        const resultMatch = /^\/operations\/([^/]+)\/result$/.exec(path);
        if (holdResult && resultMatch?.[1] === recordedOperationId) {
          control.__annotationResultRequestWaiting = true;
          await resultGate;
          control.__annotationResultRequestWaiting = false;
        }
        if (path !== '/operations/annotation' || init?.method !== 'POST') {
          return realFetch(input, init);
        }
        const submission = JSON.parse(String(init.body));
        const createReceipt = (
          window as unknown as {
            __recordedAnnotationFixture(request: unknown): Promise<unknown>;
          }
        ).__recordedAnnotationFixture;
        const receipt = await createReceipt(submission.input);
        const imported = await realFetch(new URL('/operations/annotation/import-recorded', url), {
          ...init,
          body: JSON.stringify({ subject: submission.subject, receipt }),
        });
        if (!imported.ok) return imported;
        const importedText = await imported.text();
        const importedOperation = JSON.parse(importedText) as { id?: unknown };
        if (typeof importedOperation.id === 'string') recordedOperationId = importedOperation.id;
        return new Response(importedText, {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      };
    }, options.holdResult === true);
    return;
  }
  await page.evaluate((response) => {
    const realFetch = window.fetch.bind(window);
    const results = new Map<string, unknown>();
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      if (path === '/operations/annotation' && init?.method === 'POST') {
        const submission = JSON.parse(String(init.body));
        const id = crypto.randomUUID();
        const sequence = submission.input.sequence
          .toUpperCase()
          .replace(/ /g, '')
          .replace(/\n/g, '');
        const canonical = JSON.stringify({ linear: submission.input.linear ?? false, sequence });
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)))
        )
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
        const now = Date.now() / 1000;
        results.set(id, response);
        return json(
          {
            id,
            kind: 'annotation',
            state: 'succeeded',
            subject: {
              ...submission.subject,
              input_revision: `annotation-input-v1:sha256:${digest}`,
            },
            actor_kind: 'human',
            actor_id: 'persistence-fixture',
            channel: 'desktop_ui',
            owner_instance_id: 'persistence-fixture',
            version: 3,
            created_at: now,
            updated_at: now,
            started_at: now,
            settled_at: now,
            cancel_requested_at: null,
            cancellation_mode: 'queued_only',
            cancellation_availability: 'already_settled',
            result_status: 'available',
            error: null,
          },
          202
        );
      }
      const match = /^\/operations\/([^/]+)\/result$/.exec(path);
      if (match && results.has(match[1])) {
        return json({
          operation_id: match[1],
          status: 'available',
          result: results.get(match[1]),
          error: null,
        });
      }
      return realFetch(input, init);
    };
  }, body);
}

async function insertAndSave(
  page: Page,
  documentId: string,
  position: number,
  bases: string,
  onDirty?: () => Promise<void>
): Promise<void> {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
  await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.evaluate(
    ({ id, cursor }) =>
      window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: cursor }),
    { id: documentId, cursor: position }
  );
  await page.keyboard.type(bases);
  await expect
    .poll(() => page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id], documentId))
    .toBe(true);
  await onDirty?.();
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id], documentId))
    .toBeFalsy();
}

async function substituteAndSave(page: Page, documentId: string, position: number): Promise<void> {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
  await page.evaluate(
    ({ id, at }) => {
      const store = window.__test!.getSequenceStore();
      const sequence = store.getSequence(id)?.sequence;
      if (!sequence?.[at]) throw new Error('The substitution position is outside the document.');
      const replacement = sequence[at] === 'A' ? 'C' : 'A';
      store.dispatchEdit(id, { type: 'SET_CURSOR', position: at });
      store.dispatchEdit(id, { type: 'DELETE_AFTER' });
      store.dispatchEdit(id, { type: 'INSERT', text: replacement });
    },
    { id: documentId, at: position }
  );
  await expect
    .poll(() => page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id], documentId))
    .toBe(true);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id], documentId))
    .toBeFalsy();
}

test.describe('Annotation Apply persistence', () => {
  test('maps delayed and post-review saved edits through verified lineage', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const fileName = basename(workspace.gbFile);
    const before = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    const documentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    if (!documentId) throw new Error('The fixture sequence has no stable document identity.');

    await stubAnnotationResponse(page, PLANNOTATE_RESPONSE, { holdResult: true });
    await page.getByTestId('toolbar-auto-annotate').click();
    await expect(page.getByTestId('drawer-drag-handle')).toBeVisible({ timeout: 10_000 });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await page.getByRole('button', { name: /run pLannotate/i }).click();

    await expect
      .poll(() =>
        page.evaluate(() => {
          const control = window as typeof window & {
            __annotationResultRequestWaiting?: boolean;
          };
          return control.__annotationResultRequestWaiting === true;
        })
      )
      .toBe(true);
    await insertAndSave(page, documentId, 10, 'TT');
    expect(parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence).toHaveLength(
      before.sequence.length + 2
    );

    await page.evaluate(() => {
      const control = window as typeof window & { __releaseAnnotationResult?: () => void };
      if (!control.__releaseAnnotationResult) throw new Error('Missing delayed-result release.');
      control.__releaseAnnotationResult();
    });

    const reviewCoordinates = () =>
      page.evaluate((id) => {
        const session = window.__test!.getAnnotationReviewSession(id);
        return {
          inspection: session?.nativeInspection?.status ?? null,
          reason:
            session?.nativeInspection?.status === 'unavailable'
              ? session.nativeInspection.reason
              : null,
          drafts: (session?.drafts ?? []).map((draft) => ({
            name: draft.name,
            start: draft.start,
            end: draft.end,
          })),
        };
      }, documentId);
    await expect.poll(reviewCoordinates, { timeout: 15_000 }).toEqual({
      inspection: 'ready',
      reason: null,
      drafts: [
        { name: MARKER_CDS, start: 52, end: 252 },
        { name: MARKER_PROMOTER, start: 302, end: 362 },
      ],
    });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    const coordinateProvenance = page.getByTestId('annotation-review-coordinate-provenance');
    await expect(coordinateProvenance).toContainText(
      'Coordinates were moved through 1 verified saved edit.'
    );
    await expect(coordinateProvenance).toContainText(
      'Identity and coverage scores were not recalculated.'
    );
    const applyButton = page.locator('button').filter({ hasText: /^Apply \(\d+\)$/ });
    await expect(applyButton).toHaveText(/^Apply \(2\)$/, { timeout: 15_000 });

    await insertAndSave(page, documentId, 5, 'G', async () => {
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const session = window.__test!.getAnnotationReviewSession(id);
            return (
              session?.blockedReason ??
              (session?.nativeInspection?.status === 'unavailable'
                ? session.nativeInspection.reason
                : null)
            );
          }, documentId)
        )
        .toMatch(/save|unsaved|changed|revision|commit|discard/i);
    });
    await expect.poll(reviewCoordinates, { timeout: 15_000 }).toEqual({
      inspection: 'ready',
      reason: null,
      drafts: [
        { name: MARKER_CDS, start: 53, end: 253 },
        { name: MARKER_PROMOTER, start: 303, end: 363 },
      ],
    });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await expect(coordinateProvenance).toContainText(
      'Coordinates were moved through 2 verified saved edits.'
    );

    await substituteAndSave(page, documentId, 100);
    await expect.poll(reviewCoordinates, { timeout: 15_000 }).toEqual({
      inspection: 'ready',
      reason: null,
      drafts: [
        { name: MARKER_CDS, start: 53, end: 253 },
        { name: MARKER_PROMOTER, start: 303, end: 363 },
      ],
    });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await expect(coordinateProvenance).toContainText(
      'Coordinates were moved through 3 verified saved edits.'
    );
    await expect(page.getByText('bases changed')).toHaveCount(1);

    await applyButton.click();
    await expect(applyButton).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(
        () => {
          const saved = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
          return saved.annotations
            .filter((annotation) => [MARKER_CDS, MARKER_PROMOTER].includes(annotation.name))
            .map(({ name, start, end }) => ({ name, start, end }));
        },
        { timeout: 15_000 }
      )
      .toEqual([
        { name: MARKER_CDS, start: 53, end: 253 },
        { name: MARKER_PROMOTER, start: 303, end: 363 },
      ]);

    await page.reload();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(() =>
        page.evaluate(
          ({ id, names }) => {
            const annotations = window.__test!.getSequenceStore().sequences[id]?.annotations ?? [];
            return annotations
              .filter((annotation) => names.includes(annotation.name))
              .map(({ name, start, end }) => ({ name, start, end }));
          },
          { id: documentId, names: [MARKER_CDS, MARKER_PROMOTER] }
        )
      )
      .toEqual([
        { name: MARKER_CDS, start: 53, end: 253 },
        { name: MARKER_PROMOTER, start: 303, end: 363 },
      ]);
  });

  test('refuses an external replacement that has no verified edit lineage', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    const documentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    if (!documentId) throw new Error('The fixture sequence has no stable document identity.');

    await stubAnnotationResponse(page, PLANNOTATE_RESPONSE);
    await page.getByTestId('toolbar-auto-annotate').click();
    await expect(page.getByTestId('drawer-drag-handle')).toBeVisible({ timeout: 10_000 });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await page.getByRole('button', { name: /run pLannotate/i }).click();
    const applyButton = page.locator('button').filter({ hasText: /^Apply \(\d+\)$/ });
    await expect(applyButton).toHaveText(/^Apply \(2\)$/, { timeout: 15_000 });
    await expect(applyButton).toBeEnabled();

    const current = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
    const replacedSequence = current.sequence + current.sequence.slice(0, 1);
    writeFileSync(
      workspace.gbFile,
      serializeSequenceForInPlaceSave(
        { ...current, sequence: replacedSequence, length: replacedSequence.length },
        workspace.gbFile
      )
    );
    await expect
      .poll(() =>
        page.evaluate(
          (id) => window.__test!.getSequenceStore().sequences[id]?.sequence.length,
          documentId
        )
      )
      .toBe(replacedSequence.length);
    await expect
      .poll(() =>
        page.evaluate((id) => {
          const inspection = window.__test!.getAnnotationReviewSession(id)?.nativeInspection;
          return inspection?.status === 'unavailable'
            ? {
                status: inspection.status,
                reason: inspection.reason,
                recovery: inspection.recovery,
              }
            : { status: inspection?.status ?? null, reason: null, recovery: null };
        }, documentId)
      )
      .toEqual({
        status: 'unavailable',
        reason: userMessage('annotation.resultNotApplicable'),
        recovery: 'rerun',
      });

    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await expect(applyButton).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Rerun annotation', exact: true })).toBeVisible();
    expect(readFileSync(workspace.gbFile, 'utf8')).not.toContain(MARKER_CDS);
    expect(readFileSync(workspace.gbFile, 'utf8')).not.toContain(MARKER_PROMOTER);
  });

  test('Apply persists accepted annotations to the .gb on disk and they survive a reopen', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 15000,
    });
    const documentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    expect(documentId).toBeTruthy();

    await stubAnnotationResponse(page, PLANNOTATE_RESPONSE);

    const contentBefore = readFileSync(workspace.gbFile, 'utf8');
    expect(contentBefore).not.toContain(MARKER_CDS);
    expect(contentBefore).not.toContain(MARKER_PROMOTER);

    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({
      timeout: 10000,
    });

    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await page.getByRole('button', { name: /run pLannotate/i }).click();

    const applyButton = page.locator('button').filter({ hasText: /^Apply \(\d+\)$/ });
    await expect(applyButton).toHaveText(/^Apply \(2\)$/, { timeout: 15000 });
    await applyButton.click();

    await expect(applyButton).toHaveCount(0, { timeout: 10000 });

    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8'), { timeout: 10000 })
      .toContain(MARKER_CDS);
    const contentAfter = readFileSync(workspace.gbFile, 'utf8');
    expect(contentAfter).toContain(MARKER_PROMOTER);
    expect(contentAfter).toContain('pLannotate');

    const committed = await page.evaluate(
      (args: { path: string; names: string[] }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
        const anns = store.sequences[args.path]?.annotations ?? [];
        return (
          anns
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .filter((a: any) => args.names.includes(a.name))
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .map((a: any) => ({
              name: a.name,
              type: a.type ?? null,
              start: a.start,
              end: a.end,
              source: a.qualifiers?.source?.[0] ?? null,
              status: a.qualifiers?.status?.[0] ?? null,
              color: a.color ?? null,
            }))
        );
      },
      { path: documentId!, names: [MARKER_CDS, MARKER_PROMOTER] }
    );
    expect(committed).toHaveLength(2);
    const byName = Object.fromEntries(committed.map((ann) => [ann.name, ann]));
    expect(byName[MARKER_CDS]).toMatchObject({ start: 50, end: 250 });
    expect(byName[MARKER_PROMOTER]).toMatchObject({ start: 300, end: 360 });
    expect(contentAfter).toMatch(new RegExp(`CDS\\s+50\\.\\.250`));
    expect(contentAfter).toMatch(new RegExp(`promoter\\s+300\\.\\.360`));
    const expectedColor: Record<string, string> = { CDS: '#3B82F6', promoter: '#22C55E' };
    for (const ann of committed) {
      expect(ann.source).toBe('pLannotate');
      expect(ann.status).toBeNull();
      expect(ann.color).toBe(expectedColor[ann.type as string]);
    }

    await page.reload();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 15000,
    });
    const readReloadedNames = () =>
      page.evaluate((p: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (store.sequences[p]?.annotations ?? []).map((a: any) => a.name);
      }, documentId!);
    await expect.poll(readReloadedNames, { timeout: 15000 }).toContain(MARKER_CDS);
    expect(await readReloadedNames()).toContain(MARKER_PROMOTER);
  });

  test('Apply clears the pLannotate review session (no stale draft state / indicator)', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 15000,
    });
    const documentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    expect(documentId).toBeTruthy();

    await stubAnnotationResponse(page, PLANNOTATE_RESPONSE);

    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({
      timeout: 10000,
    });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await page.getByRole('button', { name: /run pLannotate/i }).click();

    await expect
      .poll(
        () =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          page.evaluate(
            (p: string) =>
              (window as unknown as DesktopTestWindow).__test.isAnnotationReviewActive(p),
            documentId!
          ),
        { timeout: 15000 }
      )
      .toBe(true);

    const applyButton = page.locator('button').filter({ hasText: /^Apply \(\d+\)$/ });
    await expect(applyButton).toHaveText(/^Apply \(2\)$/, { timeout: 15000 });
    await applyButton.click();
    await expect(applyButton).toHaveCount(0, { timeout: 10000 });

    await expect
      .poll(
        () =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          page.evaluate(
            (p: string) =>
              (window as unknown as DesktopTestWindow).__test.isAnnotationReviewActive(p),
            documentId!
          ),
        { timeout: 6000 }
      )
      .toBe(false);

    const session = await page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (p: string) => (window as unknown as DesktopTestWindow).__test.getAnnotationReviewSession(p),
      documentId!
    );
    expect(session).toBeNull();
  });

  test('an unrecognized annotation response is presented as an error, not an empty review', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 15000,
    });
    const documentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    expect(documentId).toBeTruthy();
    const contentBefore = readFileSync(workspace.gbFile, 'utf8');

    await stubAnnotationResponse(page, { unexpected: true });

    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({
      timeout: 10000,
    });
    await page
      .locator('button[role="tab"]')
      .filter({ hasText: /plannotate/i })
      .click();
    await page.getByRole('button', { name: /run pLannotate/i }).click();

    await expect(page.getByText(userMessage('annotation.invalidResult'))).toBeVisible({
      timeout: 15000,
    });
    expect(
      await page.evaluate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (p: string) => (window as unknown as DesktopTestWindow).__test.isAnnotationReviewActive(p),
        documentId!
      )
    ).toBe(false);
    await expect(page.locator('button').filter({ hasText: /^Apply \(\d+\)$/ })).toHaveCount(0);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(contentBefore);
  });
});

test('saved annotation display failure safely reopens the same document without a second Apply', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate(
    () => window.__test!.getLoadedSequences().activeDocumentId
  );
  if (!documentId) throw new Error('The mounted document has no stable identity.');
  await stubAnnotationResponse(page, PLANNOTATE_RESPONSE);
  await page.getByTestId('toolbar-auto-annotate').click();
  await page
    .locator('button[role="tab"]')
    .filter({ hasText: /plannotate/i })
    .click();
  await page.getByRole('button', { name: /run pLannotate/i }).click();
  const apply = page.getByRole('button', { name: 'Apply (2)', exact: true });
  await expect(apply).toBeEnabled();
  await page.evaluate(async (root) => {
    const bridge = window.__test as unknown as {
      armWorkspaceOperationFailure(input: {
        stage: 'display';
        workspaceRoot: string;
      }): Promise<void>;
    };
    await bridge.armWorkspaceOperationFailure({ stage: 'display', workspaceRoot: root });
  }, workspace.dir);
  await apply.click();
  await expect.poll(() => readFileSync(workspace.gbFile, 'utf8')).toContain(MARKER_CDS);
  const saved = readFileSync(workspace.gbFile, 'utf8');
  await expect(
    page.getByRole('button', { name: 'Reopen saved document', exact: true })
  ).toBeVisible();
  await expect(page.getByText('Do not apply it again.', { exact: false })).toBeVisible();
  await expect(apply).toHaveCount(0);
  await page.getByRole('button', { name: 'Reopen saved document', exact: true }).click();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const markers = () =>
    page.evaluate(
      ({ id, names }) => {
        const sequence = window.__test!.getSequenceStore().sequences[id];
        return (sequence?.annotations ?? [])
          .filter((a) => names.includes(a.name))
          .map(({ name, start, end }) => ({ name, start, end }));
      },
      { id: documentId, names: [MARKER_CDS, MARKER_PROMOTER] }
    );
  await expect.poll(markers).toEqual([
    { name: MARKER_CDS, start: 50, end: 250 },
    { name: MARKER_PROMOTER, start: 300, end: 360 },
  ]);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(saved);
  await page.reload();
  await expect.poll(markers).toHaveLength(2);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(saved);
});

test('Refresh review recovers a confirmed native inspection without rerunning or losing selections', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate(
    () => window.__test!.getLoadedSequences().activeDocumentId
  );
  if (!documentId) throw new Error('The mounted document has no stable identity.');
  await stubAnnotationResponse(page, PLANNOTATE_RESPONSE);
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    const counts = { runs: 0, inspections: 0, applies: 0 };
    (window as unknown as { __f6Calls: typeof counts }).__f6Calls = counts;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      if (path === '/operations/annotation' && init?.method === 'POST') counts.runs += 1;
      if (path === '/operations/annotation/documents/apply') counts.applies += 1;
      if (path === '/operations/annotation/documents/inspect' && ++counts.inspections === 1) {
        return new Response(
          JSON.stringify({
            detail: {
              code: 'NATIVE_DOCUMENT_INSPECTION_UNAVAILABLE',
              reasonCode: 'dispatch_incomplete',
              message:
                'The document owner did not confirm the inspection. Refresh review to inspect the retained result again. No annotations were saved.',
            },
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return original(input, init);
    };
  });
  await page.getByTestId('toolbar-auto-annotate').click();
  await page
    .locator('button[role="tab"]')
    .filter({ hasText: /plannotate/i })
    .click();
  await page.getByRole('button', { name: /run pLannotate/i }).click();
  await expect(page.getByRole('button', { name: 'Apply (2)', exact: true })).toBeDisabled();
  await expect(
    page.getByText('The document owner did not confirm the inspection.', { exact: false })
  ).toBeVisible();
  const promoterRow = page.getByText(MARKER_PROMOTER, { exact: true }).locator('..').locator('..');
  await promoterRow.locator('input[type="checkbox"]').uncheck();
  await page.getByRole('button', { name: 'Refresh review', exact: true }).click();
  const apply = page.getByRole('button', { name: 'Apply (1)', exact: true });
  await expect(apply).toBeEnabled();
  const calls = () =>
    page.evaluate(
      () =>
        (window as unknown as { __f6Calls: { runs: number; inspections: number; applies: number } })
          .__f6Calls
    );
  expect(await calls()).toEqual({ runs: 1, inspections: 2, applies: 0 });
  await apply.click();
  await expect.poll(() => readFileSync(workspace.gbFile, 'utf8')).toContain(MARKER_CDS);
  expect(readFileSync(workspace.gbFile, 'utf8')).not.toContain(MARKER_PROMOTER);
  expect((await calls()).applies).toBe(1);
});
