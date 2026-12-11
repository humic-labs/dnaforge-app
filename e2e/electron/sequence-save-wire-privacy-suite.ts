import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenBankFull, serializeSequenceForInPlaceSave } from '@waypoint/sequence-utils';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { openSequenceDocument, type Page } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { withSequenceSaveReviewFault } from './helpers/sequence-save-review-fault';
import {
  test,
  expect,
  workflowConsent,
  workflowRows,
  nativeWorkflowResult,
  nativeWorkflowPrivacy,
} from './helpers/native-workflow-telemetry';

export function registerSequenceSaveWirePrivacyTests(
  register: (title: string, body: Parameters<typeof test>[2]) => void
) {
  const privateName = `SAVE12_NAME_${randomUUID()}`;
  const privateAnnotation = `SAVE12_ANNOTATION_${randomUUID()}`;
  const privateBases = 'ACGTTGACCTAGGCTACGATTCGGATCCTAGCTAACGTTAGCGATCGTACCTGAGTCAGGCTA';
  const projectName = `SAVE12_PROJECT_${randomUUID()}`;
  const template = parseGenBankFull(
    readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8')
  );
  const sequence = {
    ...template,
    name: privateName,
    sequence: privateBases,
    length: privateBases.length,
    annotations: [
      { name: privateAnnotation, type: 'misc_feature', start: 1, end: 12, direction: 1 as const },
    ],
  };
  const content = serializeSequenceForInPlaceSave(sequence, 'source.gb');

  test.use({ workflowInteractionCapture: true });

  async function openManagedDocument(page: Page) {
    const root = '/mock/test/workspace/native-save-acceptance';
    const scenario: AppScenario = {
      dev: { scenarioId: `native-save-${randomUUID()}`, initializeGit: true },
      workspace: {
        folders: [{ path: root, name: projectName }],
        selectedPath: `${root}/source.gb`,
      },
      files: { [`${root}/source.gb`]: content },
      sequences: { 'fixture:source': { ...sequence, id: 'fixture:source' } },
      sequenceSources: { 'fixture:source': { sourcePath: `${root}/source.gb`, name: privateName } },
      canvas: {
        tabs: [
          {
            type: 'sequence',
            entityId: 'fixture:source',
            label: privateName,
            sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:source' },
          },
        ],
        activeTabIndex: 0,
        layout: 'single',
      },
    };
    await page.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function' && Boolean(window.__test)
    );
    await page.evaluate(async (input) => {
      await window.__scenarios?.applyScenarioDev(input);
    }, scenario);
    const managedRoot = (await mountedScenarioFolder(page, projectName)).path;
    expect(managedRoot).toContain('/managed-workspaces/');
    const productFiles = (folder: string): string[] =>
      readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name.startsWith('.')) return [];
        const path = join(folder, entry.name);
        return entry.isDirectory()
          ? productFiles(path)
          : entry.isFile() && entry.name.endsWith('.gb')
            ? [path]
            : [];
      });
    const products = productFiles(managedRoot).filter(
      (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === sequence.sequence
    );
    expect(products).toHaveLength(1);
    const path = products[0];
    if (!path) throw new Error('Managed native Save product missing');
    const document = await openSequenceDocument(page, path);
    const originalBytes = readFileSync(path, 'utf8');
    const commits = () =>
      Number(
        execFileSync('git', ['rev-list', '--count', 'HEAD'], {
          cwd: managedRoot,
          encoding: 'utf8',
        }).trim()
      );
    return { ...document, path, managedRoot, originalBytes, commits, originalCommits: commits() };
  }

  register(
    'native Save joins its exact revision and Git result without leaking private material',
    async ({ noWorkspacePage: page, workflowCollector: collector }, testInfo) => {
      await workflowConsent(page);
      const document = await openManagedDocument(page);
      const imported = parseGenBankFull(readFileSync(document.path, 'utf8'));
      expect(imported.name).toBe(privateName);
      expect(imported.sequence).toBe(privateBases);
      expect(imported.annotations.some((annotation) => annotation.name === privateAnnotation)).toBe(
        true
      );
      const values = [privateName, privateAnnotation, privateBases, projectName, document.path];
      await nativeWorkflowPrivacy(collector, values);
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await page.keyboard.press('Home');
      await page.keyboard.type('AT');
      const expectedBases = `AT${privateBases}`;
      await expect
        .poll(() =>
          page.evaluate(
            (id) => window.__test?.getSequenceStore().sequences[id]?.sequence,
            document.documentId
          )
        )
        .toBe(expectedBases);
      const capturedRevision = await page.evaluate(
        (id) => window.__test?.getSequenceStore().sequenceVersions[id],
        document.documentId
      );
      expect(capturedRevision).toEqual(expect.any(Number));
      const after = collector.cursor();
      const saveGestureAt = await page.evaluate(() => Date.now());
      await page.getByTestId('edit-mode-save-btn').click();
      const terminal = await nativeWorkflowResult(collector, after, {
        workflow: 'content',
        action: 'save',
      });
      expect(terminal.workflow_status).toBe('saved');
      expect(terminal.record_write_status).toBe('written');
      expect(terminal.record_projection_status).toBe('ready');
      expect(terminal.record_history_status).toBe('committed');
      expect(terminal.state_revision).toBe(capturedRevision);
      const start = workflowRows(collector, after, 'content').find(
        (event) =>
          event.properties?.workflow_action === 'save' && event.properties.action_phase === 'start'
      )?.properties;
      if (!start) throw new Error('Accepted Save start is missing');
      expect(terminal.operation_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
      );
      expect(terminal.operation_id).toBe(start.operation_id);
      if (typeof start.occurred_at_ms !== 'number' || typeof terminal.occurred_at_ms !== 'number')
        throw new Error('Accepted Save clocks are missing');
      expect(terminal.duration_ms).toBe(terminal.occurred_at_ms - start.occurred_at_ms);
      await expect
        .poll(() => parseGenBankFull(readFileSync(document.path, 'utf8')).sequence)
        .toBe(expectedBases);
      await expect.poll(document.commits).toBe(document.originalCommits + 1);
      expect(
        await page.evaluate(
          (id) => window.__test?.getSequenceStore().dirtyPaths[id] === true,
          document.documentId
        )
      ).toBe(false);
      const replay = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === '$snapshot' &&
          Array.isArray(event.properties?.$snapshot_data) &&
          event.properties.$snapshot_data.some(
            (entry: unknown) =>
              typeof entry === 'object' &&
              entry !== null &&
              'timestamp' in entry &&
              typeof entry.timestamp === 'number' &&
              entry.timestamp >= saveGestureAt
          ),
        { after, timeoutMs: 15_000 }
      );
      expect(replay.properties?.$snapshot_data).not.toHaveLength(0);
      await nativeWorkflowPrivacy(collector, values.concat(expectedBases));
      expect(collector.findLeaks(values.concat(expectedBases), { ignoreReplay: false })).toEqual(
        []
      );
      const replayFrames = collector
        .eventsSince(after)
        .filter((event) => event.event === '$snapshot' || event.event === '$snapshot_item')
        .flatMap((event) => {
          const data = event.properties?.$snapshot_data;
          if (data === undefined) return [];
          return Array.isArray(data) ? data : [data];
        });
      expect(replayFrames.length).toBeGreaterThan(0);
      expect(
        replayFrames.every(
          (frame: unknown) =>
            typeof frame === 'object' &&
            frame !== null &&
            'type' in frame &&
            Number.isInteger(frame.type) &&
            !('cv' in frame)
        ),
        'Desktop Save replay must reach the collector as readable rrweb frames'
      ).toBe(true);
      const volume = collector.volume();
      expect(volume.requestCount).toBeGreaterThan(0);
      expect(volume.eventCount).toBeGreaterThan(0);
      expect(volume.rawBytes).toBeGreaterThan(0);
      expect(volume.decodedBytes).toBeGreaterThan(0);
      await testInfo.attach('native-save-terminal-positive-wire', {
        body: Buffer.from(
          JSON.stringify({
            capturedRevision,
            oneAcceptedSaveTerminal: true,
            additionalGitCommits: 1,
            plainReplayFrameCount: replayFrames.length,
            volume,
          })
        ),
        contentType: 'application/json',
      });
    }
  );

  for (const kind of ['projection', 'write-receipt'] as const) {
    register(
      `native Save ${kind} failure retains its written revision and private wire boundary`,
      async (
        { noWorkspacePage: page, noWorkspaceElectronApp: app, workflowCollector: collector },
        testInfo
      ) => {
        await workflowConsent(page);
        const document = await openManagedDocument(page);
        const failureMessage = `SAVE_PRIVATE_CAUSE_${randomUUID()}`;
        const expectedBases = `AT${privateBases}`;
        const values = [
          privateName,
          privateAnnotation,
          privateBases,
          expectedBases,
          projectName,
          document.path,
          failureMessage,
        ];
        await nativeWorkflowPrivacy(collector, values);
        await page.getByTestId('sequence-edit-button').click();
        await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
        await page.keyboard.press('Home');
        await page.keyboard.type('AT');
        await expect
          .poll(() =>
            page.evaluate(
              (id) => window.__test?.getSequenceStore().sequences[id]?.sequence,
              document.documentId
            )
          )
          .toBe(expectedBases);
        const capturedRevision = await page.evaluate(
          (id) => window.__test?.getSequenceStore().sequenceVersions[id],
          document.documentId
        );
        expect(capturedRevision).toEqual(expect.any(Number));
        const after = collector.cursor();
        const saveGestureAt = await page.evaluate(() => Date.now());
        await withSequenceSaveReviewFault(
          page,
          app,
          {
            documentId: document.documentId,
            sourcePath: document.path,
            kind,
            failureMessage,
          },
          async () => {
            await page.getByTestId('edit-mode-save-btn').click();
            const terminal = await nativeWorkflowResult(collector, after, {
              workflow: 'content',
              action: 'save',
            });
            expect(terminal.workflow_status).toBe('failed');
            expect(terminal.record_write_status).toBe('written');
            expect(terminal.state_revision).toBe(capturedRevision);
            expect(terminal.record_history_status).toBe(
              kind === 'projection' ? 'committed' : 'not_attempted'
            );
            expect(terminal.record_projection_status).toBe(
              kind === 'projection' ? 'failed' : 'not_attempted'
            );
            await expect
              .poll(() => parseGenBankFull(readFileSync(document.path, 'utf8')).sequence)
              .toBe(expectedBases);
            await expect
              .poll(document.commits)
              .toBe(document.originalCommits + (kind === 'projection' ? 1 : 0));
            expect(
              await page.evaluate(
                (id) => window.__test?.getSequenceStore().dirtyPaths[id] === true,
                document.documentId
              )
            ).toBe(kind === 'write-receipt');
            await expect(
              page.getByText(
                kind === 'projection'
                  ? /was saved, but the project could not finish updating/
                  : /was written, but Save could not verify it/
              )
            ).toBeVisible();
          }
        );
        await collector.waitForAcceptedEvent(
          (event) =>
            event.event === '$snapshot' &&
            Array.isArray(event.properties?.$snapshot_data) &&
            event.properties.$snapshot_data.some(
              (entry: unknown) =>
                typeof entry === 'object' &&
                entry !== null &&
                'timestamp' in entry &&
                typeof entry.timestamp === 'number' &&
                entry.timestamp >= saveGestureAt
            ),
          { after, timeoutMs: 15_000 }
        );
        await nativeWorkflowPrivacy(collector, values);
        expect(collector.findLeaks(values, { ignoreReplay: false })).toEqual([]);
        await testInfo.attach('native-save-failure-positive-wire', {
          body: Buffer.from(
            JSON.stringify({
              kind,
              capturedRevision,
              oneAcceptedTerminal: true,
              volume: collector.volume(),
            })
          ),
          contentType: 'application/json',
        });
      }
    );
  }

  register(
    'native Save preserves successful file delivery when Git commit fails without leaking its private failure',
    async ({ noWorkspacePage: page, workflowCollector: collector }, testInfo) => {
      await workflowConsent(page);
      const document = await openManagedDocument(page);
      const lockPath = join(document.managedRoot, '.git', 'index.lock');
      const ownedLock = `SAVE_PRIVATE_GIT_LOCK_${randomUUID()}`;
      const expectedBases = `AT${privateBases}`;
      const values = [
        privateName,
        privateAnnotation,
        privateBases,
        expectedBases,
        projectName,
        document.path,
        document.managedRoot,
        lockPath,
        ownedLock,
      ];
      await nativeWorkflowPrivacy(collector, values);
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await page.keyboard.press('Home');
      await page.keyboard.type('AT');
      await expect
        .poll(() =>
          page.evaluate(
            (id) => window.__test?.getSequenceStore().sequences[id]?.sequence,
            document.documentId
          )
        )
        .toBe(expectedBases);
      const capturedRevision = await page.evaluate(
        (id) => window.__test?.getSequenceStore().sequenceVersions[id],
        document.documentId
      );
      expect(capturedRevision).toEqual(expect.any(Number));
      const after = collector.cursor();
      const saveGestureAt = await page.evaluate(() => Date.now());
      writeFileSync(lockPath, ownedLock, { flag: 'wx' });
      const observed = await Promise.allSettled([
        (async () => {
          await page.getByTestId('edit-mode-save-btn').click();
          const terminal = await nativeWorkflowResult(collector, after, {
            workflow: 'content',
            action: 'save',
          });
          expect(terminal.workflow_status).toBe('saved');
          expect(terminal.record_write_status).toBe('written');
          expect(terminal.record_history_status).toBe('failed');
          expect(terminal.record_projection_status).toBe('ready');
          expect(terminal.state_revision).toBe(capturedRevision);
          await expect
            .poll(() => parseGenBankFull(readFileSync(document.path, 'utf8')).sequence)
            .toBe(expectedBases);
          expect(document.commits()).toBe(document.originalCommits);
          expect(
            await page.evaluate(
              (id) => window.__test?.getSequenceStore().dirtyPaths[id] === true,
              document.documentId
            )
          ).toBe(false);
          await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
        })(),
      ]);
      const restored = await Promise.allSettled([
        (async () => {
          expect(readFileSync(lockPath, 'utf8')).toBe(ownedLock);
          unlinkSync(lockPath);
        })(),
      ]);
      const failures = [...observed, ...restored]
        .filter((result) => result.status === 'rejected')
        .map((result) => result.reason);
      if (failures.length)
        throw new AggregateError(failures, 'Native Save or owned Git lock cleanup failed');
      await collector.waitForAcceptedEvent(
        (event) =>
          event.event === '$snapshot' &&
          Array.isArray(event.properties?.$snapshot_data) &&
          event.properties.$snapshot_data.some(
            (entry: unknown) =>
              typeof entry === 'object' &&
              entry !== null &&
              'timestamp' in entry &&
              typeof entry.timestamp === 'number' &&
              entry.timestamp >= saveGestureAt
          ),
        { after, timeoutMs: 15_000 }
      );
      await nativeWorkflowPrivacy(collector, values);
      expect(collector.findLeaks(values, { ignoreReplay: false })).toEqual([]);
      await testInfo.attach('native-save-git-failure-positive-wire', {
        body: Buffer.from(
          JSON.stringify({
            capturedRevision,
            fileWritten: true,
            historyFailed: true,
            volume: collector.volume(),
          })
        ),
        contentType: 'application/json',
      });
    }
  );
}
