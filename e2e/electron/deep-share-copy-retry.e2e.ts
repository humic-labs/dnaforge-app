// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import { ADMINISTRATION_SETTINGS_DEFAULTS } from '../../apps/desktop/src/shared/administration';
import type {
  AdministrationAction,
  AdministrationRequest,
} from '../../apps/desktop/src/shared/administration';

const LINK = 'https://dnaforge.invalid/d/fixture#synthetic';
const ACCOUNT = '33850000-0000-4000-8000-000000000002';
const SOURCE = `LOCUS       Share_fixture 8 bp DNA linear SYN 01-JAN-2026
DEFINITION  Synthetic share fixture
ORIGIN
        1 acgtacgt
//
`;

test.use({ sidecarOwnership: 'electron' });

test('native Deep Share retries the clipboard without republishing', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  const key = `owned-share-copy-${randomUUID()}`;
  await electronApp.evaluate(
    ({ clipboard, ipcMain }, { key, link, account, settings }) => {
      const actionId = 'owned-share-action';
      const originalClipboardWrite = clipboard.writeText;
      const operations: string[] = [];
      const copies: string[] = [];
      const blocked: string[] = [];
      let action: AdministrationAction | undefined;
      const blockedChannels = ['deepShare:publish', 'cloudSync:setEnabled'];
      for (const channel of blockedChannels) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          blocked.push(channel);
          throw new Error('This fixture does not contact a publication provider');
        });
      }
      ipcMain.removeHandler('administration:execute');
      ipcMain.handle('administration:execute', (_event, { operation }: AdministrationRequest) => {
        if (operation.kind === 'inspect-settings' || operation.kind === 'adopt-settings') {
          const patch = operation.kind === 'adopt-settings' ? operation.patch : {};
          return {
            kind: 'settings',
            snapshot: {
              ownerId: 'owned-settings',
              generation: 1,
              revision: 'settings-1',
              values: { ...settings, ...patch },
              adopted: Object.keys(patch),
              persistence: 'saved',
              unsavedKeys: [],
            },
            stateChanged: false,
          };
        }
        operations.push(operation.kind);
        if (operation.kind === 'prepare-share') {
          const selection = operation.selection;
          if (!selection.workspaceUuid || !selection.rootArtifactId || action)
            throw new Error('Expected one prepare call for the owned share');
          const artifact = {
            id: selection.rootArtifactId,
            type: 'sequence' as const,
            name: 'Share fixture',
          };
          action = {
            id: actionId,
            revision: 'prepared',
            createdAt: new Date().toISOString(),
            expiresAt: '2035-01-01T00:00:00Z',
            account: { accountId: account, desktopSessionId: 'owned-desktop-session' },
            originAgent: null,
            target: {
              kind: 'share',
              selection,
              review: {
                workspace: {
                  uuid: selection.workspaceUuid,
                  name: 'Share fixture',
                  remoteWorkspaceId: 'owned-remote-placeholder',
                },
                rootArtifactId: artifact.id,
                rootArtifact: artifact,
                manifest: {
                  rootArtifactId: artifact.id,
                  artifacts: [artifact],
                  relationships: [],
                  files: [],
                  chats: [],
                  omissions: [],
                },
                files: [],
                chats: [],
                conversationCandidates: [],
                digest: 'a'.repeat(64),
              },
            },
            state: 'prepared',
            effects: [],
          };
        } else if (
          operation.kind === 'execute-action' &&
          operation.actionId === actionId &&
          operation.expectedRevision === 'prepared' &&
          action?.state === 'prepared'
        ) {
          action = {
            ...action,
            state: 'completed',
            revision: 'completed',
            result: {
              ok: true,
              url: link,
              shortId: 'fixture',
              shareId: 'owned-share',
              versionId: 'owned-version',
              versionNumber: 3,
              versionContentSha256: 'b'.repeat(64),
              bundleId: 'owned-bundle',
              bundleContentSha256: 'c'.repeat(64),
            },
          };
        } else {
          throw new Error('Unexpected native share operation');
        }
        return { kind: 'action', action };
      });
      clipboard.writeText = (text: string) => {
        copies.push(text);
        if (copies.length === 1) throw new Error('SYNTHETIC_CLIPBOARD_REFUSAL');
      };
      Reflect.set(globalThis, key, {
        read: () => ({ operations, copies, blocked, state: action?.state }),
        dispose: () => {
          clipboard.writeText = originalClipboardWrite;
          ipcMain.removeHandler('administration:execute');
          for (const channel of blockedChannels) ipcMain.removeHandler(channel);
          Reflect.deleteProperty(globalThis, key);
        },
      });
    },
    { key, link: LINK, account: ACCOUNT, settings: ADMINISTRATION_SETTINGS_DEFAULTS }
  );

  const read = () =>
    electronApp.evaluate((_electron, key) => {
      const control = Reflect.get(globalThis, key) as { read: () => unknown };
      return control.read();
    }, key);
  try {
    await page.evaluate(
      async ({ source, account }) => {
        const project = await window.electronAPI.workspace.createEmptyWorkspace({
          name: 'Share fixture project',
        });
        const imported = await window.electronAPI.workspace.importSequenceFromContent({
          targetRoot: project.rootPath,
          relativePath: 'Share fixture.gb',
          content: source,
          collisionPolicy: 'refuse',
        });
        if (imported.kind !== 'imported') throw new Error('The owned share fixture import failed');
        await window.__test.mountFolderInPlace(project.rootPath);
        await window.__test.waitForWorkspaceReconcileIdle(project.rootPath);
        window.__test.setAuthState({
          status: 'signed-in',
          session: { accountId: account, email: 'share@example.invalid', displayName: 'Fixture' },
        });
      },
      { source: SOURCE, account: ACCOUNT }
    );
    await fileTreeItemByName(page, 'Share fixture').dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    const share = page.getByTestId('deep-share-button');
    await expect(share).toBeEnabled();
    await share.click();
    const dialog = page.getByTestId('deep-share-dialog');
    await dialog.getByRole('button', { name: 'Publish & copy link', exact: true }).click();

    const retry = dialog.getByRole('button', { name: 'Copy published link', exact: true });
    await expect(retry).toBeEnabled();
    await expect(dialog).toContainText('Version 3 is published');
    await expect(dialog).toContainText('Copy failed');
    await expect(dialog).not.toContainText('SYNTHETIC_CLIPBOARD_REFUSAL');
    const expected = {
      operations: ['prepare-share', 'execute-action'],
      blocked: [],
      state: 'completed',
    };
    expect(await read()).toEqual({ ...expected, copies: [LINK] });
    await info.attach('deep-share-published-copy-refused', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    await retry.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Deep Share published and link copied. Version 3.')).toBeVisible();
    expect(await read()).toEqual({ ...expected, copies: [LINK, LINK] });
    await info.attach('deep-share-copy-retried', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await electronApp.evaluate((_electron, key) => {
      const control = Reflect.get(globalThis, key) as { dispose: () => void };
      control.dispose();
    }, key);
  }
});
