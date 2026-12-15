// @electron-lane linux
import { basename } from 'path';
import { expect, test, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { findORFs } from '@waypoint/sequence-utils';
import { sampleCanvasBand } from '../helpers/canvas-pixel-assertions';
import { waitForPaintFlush } from '../helpers/wait-for-settled';
import {
  anyRequestContains,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { rightClickInsideSelection } from './helpers/ask-ai-gesture';
import { readToolFailureRecords } from '../helpers/tool-failure-records';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const ASK_AI_LABEL = 'Ask Agent';

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };

async function openFixture(page: Page, gbFile: string): Promise<void> {
  const fileName = basename(gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });
}

async function sequenceTabEntityId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    for (const panel of Object.values(store.panels) as any[]) {
      const tab = panel.tabs.find((t: any) => t.type === 'sequence');
      if (tab) return tab.entityId as string;
    }
    throw new Error('no sequence tab open');
  });
}

async function currentSelection(page: Page, entityId: string): Promise<unknown> {
  return page.evaluate(
    (id) =>
      (window as unknown as DesktopTestWindow).__test.workspaceSelection?.[id]?.selection ?? null,
    entityId
  );
}

async function openChatTab(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as {
      __chatStore: { getState: () => { newConversation: (p: string | null) => Promise<string> } };
      __workspaceStore: { getState: () => { folders: Array<{ path: string; pinned?: boolean }> } };
      __test: { getCanvasStore: () => { openChatTab: (id?: string) => unknown } };
    };
    const bucket = w.__workspaceStore.getState().folders.find((f) => !f.pinned)?.path ?? null;
    const convId = await w.__chatStore.getState().newConversation(bucket);
    w.__test.getCanvasStore().openChatTab(convId);
  });
}

async function sendQuestion(page: Page, text: string): Promise<void> {
  await sendWhenReady(page, text);
}

async function sequenceEntityIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    return (Object.values(store.panels) as any[]).flatMap((p) =>
      p.tabs.filter((t: any) => t.type === 'sequence').map((t: any) => t.entityId as string)
    );
  });
}

async function tabHighlightRange(page: Page, entityId: string): Promise<unknown> {
  return page.evaluate((id) => {
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    for (const panel of Object.values(store.panels) as any[]) {
      const tab = panel.tabs.find((t: any) => t.type === 'sequence' && t.entityId === id);
      if (tab) return tab.viewState?.highlightRange ?? null;
    }
    return 'no-tab';
  }, entityId);
}

async function stagedDescriptor(page: Page): Promise<any> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __chatStore: {
        getState: () => { pendingAskAiPicker: { reference: { data: string | null } } | null };
      };
    };
    const raw = w.__chatStore.getState().pendingAskAiPicker?.reference?.data ?? null;
    return raw ? JSON.parse(raw) : null;
  });
}

async function stagedDeepLinkParams(page: Page): Promise<any> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __chatStore: {
        getState: () => {
          pendingAskAiPicker: { reference: { deep_link_params: string | null } } | null;
        };
      };
    };
    const raw = w.__chatStore.getState().pendingAskAiPicker?.reference?.deep_link_params ?? null;
    return raw ? JSON.parse(raw) : null;
  });
}

async function firstCutSite(
  page: Page,
  documentId: string,
  enzyme: string
): Promise<{ recognitionStart: number; recognitionEnd: number }> {
  const sites = await page.evaluate(
    ({ id, e }) => (window as unknown as DesktopTestWindow).__test.getCutSitesForSequence(id, [e]),
    { id: documentId, e: enzyme }
  );
  if (!sites || sites.length === 0) throw new Error(`no ${enzyme} site in ${documentId}`);
  return sites[0];
}

async function activateEnzymes(page: Page, enzymes: string[]): Promise<void> {
  await page.waitForFunction(
    () => {
      const sync = (window as unknown as DesktopTestWindow).__test?.enzymeColorSync;
      const bridge = sync && Object.values(sync)[0];
      return !!bridge && (bridge as any).getAvailableEnzymeCount() > 0;
    },
    { timeout: 20_000 }
  );
  const added = await page.evaluate((names) => {
    const sync = (window as unknown as DesktopTestWindow).__test.enzymeColorSync;
    return (Object.values(sync)[0] as any).activate(names);
  }, enzymes);
  expect(added, 'all requested enzymes found in the catalog').toBe(enzymes.length);
  await page.waitForFunction(
    (n) => {
      const sync = (window as unknown as DesktopTestWindow).__test?.enzymeColorSync;
      const bridge = sync && Object.values(sync)[0];
      if (!bridge) return false;
      const r = (bridge as any).getReport();
      return r.scanPhase === 'complete' && Object.keys(r.twoD).length >= n;
    },
    enzymes.length,
    { timeout: 20_000 }
  );
}

async function askAiOverSelection(
  page: Page,
  entityId: string,
  selectionRange: { start: number; end: number; wraps?: boolean }
): Promise<void> {
  const opened = await rightClickInsideSelection(page, entityId, selectionRange, ASK_AI_LABEL);
  expect(opened, `menu with "${ASK_AI_LABEL}" opened inside the selection`).toBe(true);
  await page.locator('button', { hasText: ASK_AI_LABEL }).click();
  await expect(page.getByTestId('ask-ai-picker')).toBeVisible({ timeout: 10_000 });
}

async function patchSequenceTabViewState(
  page: Page,
  entityId: string,
  patch: Record<string, unknown>
): Promise<void> {
  await page.evaluate(
    ({ id, patch }) => {
      const cs = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
      for (const panel of Object.values(cs.panels) as any[]) {
        const tab = panel.tabs.find((t: any) => t.type === 'sequence' && t.entityId === id);
        if (tab) {
          cs.setTabViewState(panel.id, tab.id, patch);
          return;
        }
      }
      throw new Error(`no sequence tab with entityId=${id}`);
    },
    { id: entityId, patch }
  );
}

async function tabOriginOffset(page: Page, entityId: string): Promise<number | null | string> {
  return page.evaluate((id) => {
    const cs = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    for (const panel of Object.values(cs.panels) as any[]) {
      const tab = panel.tabs.find((t: any) => t.type === 'sequence' && t.entityId === id);
      if (tab) return tab.viewState?.sequenceOriginOffset ?? null;
    }
    return 'no-tab';
  }, entityId);
}

async function primerDebug(page: Page, entityId: string): Promise<any> {
  return page.evaluate(
    (id) => ((window as unknown as DesktopTestWindow).__sequencePrimerDebug ?? {})[id] ?? null,
    entityId
  );
}

async function createForwardPrimerOverSelection(
  page: Page,
  entityId: string,
  selectionRange: { start: number; end: number }
): Promise<void> {
  await expect
    .poll(async () => (await primerDebug(page, entityId))?.primerSequenceId ?? null, {
      timeout: 15_000,
    })
    .not.toBeNull();

  const CREATE_LABEL = 'Create Forward Primer →';
  const opened = await rightClickInsideSelection(page, entityId, selectionRange, CREATE_LABEL);
  expect(opened, `menu with "${CREATE_LABEL}" opened inside the selection`).toBe(true);

  const handle = await page.evaluateHandle((label) => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const s = getComputedStyle(el);
      return s.position === 'fixed' && s.zIndex === '10000';
    });
    for (const menu of menus) {
      for (const b of Array.from(menu.querySelectorAll('button'))) {
        if ((b.textContent ?? '').trim() === label) return b;
      }
    }
    return null;
  }, CREATE_LABEL);
  const el = handle.asElement();
  if (!el) throw new Error('Create Forward Primer menu item not found');
  await el.dispatchEvent('mousedown');

  await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });
  const form = page.getByTestId('primer-creation-form');
  await expect(form).toBeVisible({ timeout: 10_000 });
  await form.getByTestId('primer-name-input').fill('AskAI_F1');
  await form.locator('button[type="submit"]').click();

  await expect
    .poll(async () => (await primerDebug(page, entityId))?.primerDisplayCount ?? 0, {
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(1);

  await page.getByTestId('toolbar-primers').click();
  await expect(page.getByTestId('primers-drawer')).toHaveCount(0, { timeout: 10_000 });
}

test.describe('closed-loop Ask AI (Electron)', () => {
  test('right-click selection seeds a coordinate chip without auto-sending', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const selectionRange = { start: 20, end: 160 };
    const opened = await rightClickInsideSelection(page, entityId, selectionRange, ASK_AI_LABEL);
    expect(opened, `menu with "${ASK_AI_LABEL}" opened inside the selection`).toBe(true);
    const selection = (await currentSelection(page, entityId)) as RangeSelection;

    await page.locator('button', { hasText: ASK_AI_LABEL }).click();

    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });

    const sel = selection as RangeSelection;
    const pickerChip = picker.locator('[data-testid^="ref-chip-"]').first();
    await expect(pickerChip).toBeVisible();
    const pickerChipText = (await pickerChip.textContent()) ?? '';
    expect(pickerChipText, `chip "${pickerChipText}" carries the 1-indexed coordinates`).toContain(
      String(sel.start + 1)
    );
    expect(pickerChipText).toContain(String(sel.end + 1));

    await expect(page.getByTestId('ask-ai-picker-new-badge')).toHaveAttribute(
      'data-active',
      'true'
    );
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden({ timeout: 10_000 });

    const inline = page.getByTestId('ask-ai-inline-chat');
    await expect(inline).toBeVisible({ timeout: 10_000 });
    const chip = inline.locator('[data-testid^="ref-chip-"]').first();
    await expect(chip).toBeVisible({ timeout: 10_000 });
    const chipText = (await chip.textContent()) ?? '';
    expect(chipText).toContain(String(sel.start + 1));
    expect(chipText).toContain(String(sel.end + 1));

    await expect(page.getByTestId('user-message')).toHaveCount(0);
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);
    await expect(chip).toBeVisible();
    await expect(inline.getByTestId('ai-input')).toBeVisible();
  });

  test('an ORIGIN-SPANNING (wrapping) selection can be asked about — menu enabled + chip carries wraps', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const selectionRange = { start: 2600, end: 400, wraps: true };
    const opened = await rightClickInsideSelection(page, entityId, selectionRange, ASK_AI_LABEL);
    expect(opened, `"${ASK_AI_LABEL}" is available for an origin-spanning selection`).toBe(true);

    await page.locator('button', { hasText: ASK_AI_LABEL }).click();
    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });

    const dlp = await stagedDeepLinkParams(page);
    expect(dlp?.wraps, 'staged reference deep_link_params carries wraps:true').toBe(true);
    expect(dlp?.start).toBe(selectionRange.start + 1);
    expect(dlp?.end).toBe(selectionRange.end + 1);
    expect(dlp.start).toBeGreaterThan(dlp.end);
  });

  test('picking an older conversation opens it INLINE (docked pane undisturbed), then Open-in-chat-pane hands off to ONE tab', async ({
    page,
    workspace,
  }) => {
    const seeded = await page.evaluate(async () => {
      const w = window as unknown as {
        __workspaceStore: {
          getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
        };
        __chatStore: { getState: () => { newConversation: (p: string | null) => Promise<string> } };
        __canvasStore: { getState: () => { openChatTab: (id?: string) => unknown } };
      };
      const bucket = w.__workspaceStore.getState().folders.find((f) => !f.pinned)?.path ?? null;
      const chat = w.__chatStore.getState();
      const older = await chat.newConversation(bucket);
      await new Promise((r) => setTimeout(r, 10));
      const current = await chat.newConversation(bucket);
      w.__canvasStore.getState().openChatTab(current);
      return { bucket, older, current };
    });

    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const chatEntityIds = () =>
      page.evaluate(() => {
        const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
        return (Object.values(store.panels) as any[]).flatMap((p) =>
          p.tabs.filter((t: any) => t.type === 'chat').map((t: any) => t.entityId as string)
        );
      });

    expect(await chatEntityIds()).toEqual([seeded.current]);

    const selectionRange = { start: 20, end: 160 };
    const opened = await rightClickInsideSelection(page, entityId, selectionRange, ASK_AI_LABEL);
    expect(opened, `menu with "${ASK_AI_LABEL}" opened inside the selection`).toBe(true);

    await page.locator('button', { hasText: ASK_AI_LABEL }).click();

    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });

    const olderRow = page.getByTestId(`ask-ai-picker-target-${seeded.older}`);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowDown');
      await waitForPaintFlush(page, 1);
      if ((await olderRow.count()) > 0 && (await olderRow.getAttribute('data-active')) === 'true') {
        break;
      }
    }
    await expect(olderRow).toHaveAttribute('data-active', 'true');

    await expect(picker.getByTestId('ask-ai-picker-preview-none')).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden({ timeout: 10_000 });

    const inline = page.getByTestId('ask-ai-inline-chat');
    await expect(inline).toBeVisible({ timeout: 10_000 });
    await expect(inline).toHaveAttribute('data-conversation-id', seeded.older);

    expect(await chatEntityIds()).toEqual([seeded.current]);

    const chip = inline.locator('[data-testid^="ref-chip-"]').first();
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('user-message')).toHaveCount(0);
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);
    await expect(inline.getByTestId('ai-input')).toBeVisible();

    const sourcePanelId = (await page.evaluate((sequenceEntityId) => {
      const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
      return Object.values(store.panels).find((panel: any) =>
        panel.tabs.some((tab: any) => tab.type === 'sequence' && tab.entityId === sequenceEntityId)
      )?.id;
    }, entityId)) as string | undefined;
    if (!sourcePanelId) throw new Error('source sequence pane missing before chat handoff');
    expect(
      await page.evaluate(
        () =>
          Object.keys((window as unknown as DesktopTestWindow).__test.getCanvasStore().panels)
            .length
      )
    ).toBe(1);

    await inline.getByTestId('ask-ai-inline-open-in-pane').click();
    await expect(inline).toBeHidden({ timeout: 10_000 });
    await expect.poll(() => chatEntityIds()).toEqual([seeded.older]);
    const readHandoffState = () =>
      page.evaluate(
        ({ sequenceEntityId, expectedConversationId }) => {
          const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
          const panels = Object.values(store.panels) as any[];
          const sequencePanel = panels.find((panel) =>
            panel.tabs.some(
              (tab: any) => tab.type === 'sequence' && tab.entityId === sequenceEntityId
            )
          );
          const chatPanel = panels.find((panel) =>
            panel.tabs.some(
              (tab: any) => tab.type === 'chat' && tab.entityId === expectedConversationId
            )
          );
          return {
            panelCount: panels.length,
            sequencePanelId: sequencePanel?.id ?? null,
            chatPanelId: chatPanel?.id ?? null,
            focusedPanelId: store.focusedPanelId,
          };
        },
        { sequenceEntityId: entityId, expectedConversationId: seeded.older }
      );
    await expect
      .poll(() => readHandoffState())
      .toMatchObject({
        panelCount: 2,
        sequencePanelId: sourcePanelId,
      });
    const handoffState = await readHandoffState();
    expect(handoffState.chatPanelId).not.toBe(sourcePanelId);
    expect(handoffState.focusedPanelId).toBe(handoffState.chatPanelId);
  });

  test('Open in chat pane reuses an existing opposite pane instead of creating a third', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);
    const staged = await page.evaluate(
      async ({ sequenceEntityId }) => {
        const w = window as unknown as {
          __workspaceStore: {
            getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
          };
          __chatStore: {
            getState: () => {
              newConversation: (path: string | null) => Promise<string>;
              setAskAiInlineChat: (inline: {
                conversationId: string;
                workspacePath: string | null;
                sourcePanelId: string;
              }) => void;
            };
          };
          __test: {
            getCanvasStore: () => {
              panels: Record<
                string,
                { id: string; tabs: Array<{ type: string; entityId: string }> }
              >;
              splitPanel: (panelId: string, direction: 'vertical') => string;
              openTab: (
                panelId: string,
                tab: { type: 'file'; entityId: string; label: string }
              ) => string;
              focusPanel: (panelId: string) => void;
            };
          };
        };
        const store = w.__test.getCanvasStore();
        const sourcePanelId = Object.values(store.panels).find((panel) =>
          panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === sequenceEntityId)
        )?.id;
        if (!sourcePanelId) throw new Error('sequence source panel missing');
        const oppositePanelId = store.splitPanel(sourcePanelId, 'vertical');
        store.openTab(oppositePanelId, {
          type: 'file',
          entityId: `notes:${sequenceEntityId}`,
          label: 'notes.txt',
        });
        store.focusPanel(sourcePanelId);
        const bucket =
          w.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
        const conversationId = await w.__chatStore.getState().newConversation(bucket);
        w.__chatStore.getState().setAskAiInlineChat({
          conversationId,
          workspacePath: bucket,
          sourcePanelId,
        });
        return { sourcePanelId, oppositePanelId, conversationId };
      },
      { sequenceEntityId: entityId }
    );

    const inline = page.getByTestId('ask-ai-inline-chat');
    await expect(inline).toBeVisible({ timeout: 10_000 });
    await inline.getByTestId('ask-ai-inline-open-in-pane').click();
    await expect(inline).toBeHidden({ timeout: 10_000 });

    await expect
      .poll(() =>
        page.evaluate((conversationId) => {
          const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
          const panels = Object.values(store.panels) as any[];
          const chatPanel = panels.find((panel) =>
            panel.tabs.some((tab: any) => tab.type === 'chat' && tab.entityId === conversationId)
          );
          return {
            panelCount: panels.length,
            chatPanelId: chatPanel?.id ?? null,
            focusedPanelId: store.focusedPanelId,
          };
        }, staged.conversationId)
      )
      .toEqual({
        panelCount: 2,
        chatPanelId: staged.oppositePanelId,
        focusedPanelId: staged.oppositePanelId,
      });
  });

  test('opening an EXISTING conversation inline loads its history from the DB (not the empty greeting)', async ({
    page,
  }) => {
    const seeded = await page.evaluate(async () => {
      const w = window as unknown as {
        __workspaceStore: {
          getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
        };
        __chatStore: { getState: () => { newConversation: (p: string | null) => Promise<string> } };
        __test: { getCanvasStore: () => { openChatTab: (id?: string) => unknown } };
      };
      const bucket = w.__workspaceStore.getState().folders.find((f) => !f.pinned)?.path ?? null;
      const withHistory = await w.__chatStore.getState().newConversation(bucket);
      w.__test.getCanvasStore().openChatTab(withHistory);
      return { bucket, withHistory };
    });

    await setupCapturingToolLLM(page, [createTextSSE('An earlier answer about pUC19.')]);
    await sendQuestion(page, 'An earlier question about this plasmid.');
    await expect(page.getByTestId('assistant-message')).toHaveCount(1, { timeout: 30_000 });

    await expect
      .poll(() =>
        page.evaluate((id) => {
          const s = (
            window as unknown as {
              __chatStore: {
                getState: () => {
                  _convStates: Map<string, { isLoading: boolean; isStreaming: boolean }>;
                };
              };
            }
          ).__chatStore
            .getState()
            ._convStates.get(id);
          return s ? s.isLoading || s.isStreaming : false;
        }, seeded.withHistory)
      )
      .toBe(false);

    const otherId = await page.evaluate(async (bucket) => {
      const w = window as unknown as {
        __chatStore: {
          getState: () => {
            newConversation: (p: string | null) => Promise<string>;
            switchConversation: (id: string) => Promise<void>;
          };
        };
        __test: { getCanvasStore: () => { retargetChatTab: (id: string) => unknown } };
      };
      const other = await w.__chatStore.getState().newConversation(bucket);
      w.__test.getCanvasStore().retargetChatTab(other);
      await w.__chatStore.getState().switchConversation(other);
      return other;
    }, seeded.bucket);

    const chatTabIds = () =>
      page.evaluate(() => {
        const store = (
          window as unknown as {
            __test: {
              getCanvasStore: () => {
                panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
              };
            };
          }
        ).__test.getCanvasStore();
        return Object.values(store.panels).flatMap((p) =>
          p.tabs.filter((t) => t.type === 'chat').map((t) => t.entityId)
        );
      });
    await expect.poll(() => chatTabIds()).toEqual([otherId]);

    await page.evaluate((id) => {
      const store = (
        window as unknown as {
          __chatStore: {
            getState: () => { _convStates: Map<string, unknown> };
            setState: (
              updater: (state: { _convStates: Map<string, unknown> }) => {
                _convStates: Map<string, unknown>;
              }
            ) => void;
          };
        }
      ).__chatStore;
      store.setState((state) => {
        const states = new Map(state._convStates);
        states.delete(id);
        return { _convStates: states };
      });
    }, seeded.withHistory);

    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            !(
              window as unknown as {
                __chatStore: { getState: () => { _convStates: Map<string, unknown> } };
              }
            ).__chatStore
              .getState()
              ._convStates.has(id),
          seeded.withHistory
        )
      )
      .toBe(true);

    await page.evaluate(
      ({ id, bucket }) => {
        (
          window as unknown as {
            __chatStore: {
              getState: () => {
                setAskAiInlineChat: (v: {
                  conversationId: string;
                  workspacePath: string | null;
                }) => void;
              };
            };
          }
        ).__chatStore
          .getState()
          .setAskAiInlineChat({ conversationId: id, workspacePath: bucket });
      },
      { id: seeded.withHistory, bucket: seeded.bucket }
    );

    const inline = page.getByTestId('ask-ai-inline-chat');
    await expect(inline).toBeVisible({ timeout: 10_000 });
    await expect(inline.getByText('An earlier question about this plasmid.')).toBeVisible({
      timeout: 10_000,
    });
    await expect(inline.getByText('An earlier answer about pUC19.')).toBeVisible();

    const requests = await getCapturedToolRequests(page);
    expect(requests.length).toBeGreaterThan(0);
    const assertNodeLedger = () => {
      const recorded = readToolFailureRecords().requestBodies;
      expect(recorded.length).toBe(requests.length);
      expect(recorded.every((body, index) => body === requests[index])).toBe(true);
    };
    assertNodeLedger();
    await page.close();
    assertNodeLedger();
  });

  test('the REAL highlight_range tool paints in an already-open viewer, then the one-shot clears', async ({
    page,
    workspace,
  }) => {
    await openChatTab(page);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await setupCapturingToolLLM(page, [
      createToolCallSSE(
        [{ name: 'highlight_range', input: { documentId, start: 100, end: 180 } }],
        'Opening pUC19.'
      ),
      createTextSSE('Opened.'),
      createToolCallSSE(
        [{ name: 'highlight_range', input: { documentId, start: 400, end: 470 } }],
        'Highlighting 400-470.'
      ),
      createTextSSE('Highlighted.'),
    ]);

    await sendQuestion(page, 'Open pUC19 and highlight 100-180.');
    await expect.poll(() => sequenceEntityIds(page), { timeout: 20_000 }).toContain(documentId);
    await expect
      .poll(async () => anyRequestContains(await getCapturedToolRequests(page), 'tool_result'), {
        timeout: 20_000,
      })
      .toBe(true);

    await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');

    await sendQuestion(page, 'Now highlight bases 400 to 470.');
    await expect
      .poll(() => currentSelection(page, documentId), { timeout: 15_000 })
      .toEqual({ kind: 'range', start: 399, end: 469 });
    await expect
      .poll(
        async () =>
          (
            await sampleCanvasBand(page, 'sequence-viewer-container', {
              canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
            })
          ).yellowishPixels,
        {
          timeout: 15_000,
        }
      )
      .toBeGreaterThan(200);

    await expect.poll(() => tabHighlightRange(page, documentId), { timeout: 10_000 }).toBeNull();
  });

  test('the REAL highlight_range tool opens + splits a sequence panel beside the chat when the file is not open', async ({
    page,
    workspace,
  }) => {
    await openChatTab(page);
    expect(await sequenceEntityIds(page)).toEqual([]);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    await setupCapturingToolLLM(page, [
      createToolCallSSE(
        [{ name: 'highlight_range', input: { documentId, start: 100, end: 180 } }],
        'Opening pUC19 and highlighting.'
      ),
      createTextSSE('Opened and highlighted.'),
    ]);
    await sendQuestion(page, 'Highlight bases 100 to 180 in pUC19.');

    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const cs = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
            const panels = Object.values(cs.panels) as any[];
            const chatPanel = panels.find((p) => p.tabs.some((t: any) => t.type === 'chat'));
            const seqPanel = panels.find((p) =>
              p.tabs.some((t: any) => t.type === 'sequence' && t.entityId === id)
            );
            return seqPanel && chatPanel ? seqPanel.id !== chatPanel.id : false;
          }, documentId),
        { timeout: 20_000 }
      )
      .toBe(true);

    expect(anyRequestContains(await getCapturedToolRequests(page), 'opened')).toBe(true);
  });

  test('the REAL highlight_range tool degrades a disjoint regions[] to the first region (never min..max)', async ({
    page,
    workspace,
  }) => {
    test.skip(true, 'known issue: regions[] open-beside-chat, see above');
    await openChatTab(page);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    await setupCapturingToolLLM(page, [
      createToolCallSSE(
        [
          {
            name: 'highlight_range',
            input: {
              documentId,
              regions: [
                { start: 100, end: 180 },
                { start: 300, end: 320 },
                { start: 440, end: 470 },
              ],
            },
          },
        ],
        'Highlighting the disjoint regions.'
      ),
      createTextSSE('Highlighted the first of three regions.'),
    ]);
    await sendQuestion(page, 'Highlight the catalytic triad.');

    await expect.poll(() => sequenceEntityIds(page), { timeout: 20_000 }).toContain(documentId);
    await expect
      .poll(
        async () => {
          const reqs = await getCapturedToolRequests(page);
          return (
            anyRequestContains(reqs, 'single-highlight-viewer') &&
            anyRequestContains(reqs, '"regionCount":3')
          );
        },
        { timeout: 20_000 }
      )
      .toBe(true);

    const staged = await page.evaluate((id) => {
      const cs = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
      const panels = Object.values(cs.panels) as any[];
      for (const p of panels) {
        for (const t of p.tabs) {
          if (t.type === 'sequence' && t.entityId === id) {
            return t.pendingViewState?.highlightRange ?? t.viewState?.highlightRange ?? null;
          }
        }
      }
      return null;
    }, documentId);
    expect(staged).toMatchObject({ start: 99, end: 179 });
    expect(staged?.end).not.toBe(469);
  });

  test('cut sites ON over the selection → descriptor carries visibleOverlays.restrictionSites with the overlapping enzyme', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const site = await firstCutSite(page, entityId, 'EcoRI');

    await activateEnzymes(page, ['EcoRI']);

    await askAiOverSelection(page, entityId, { start: 20, end: site.recognitionStart + 10 });

    const descriptor = await stagedDescriptor(page);
    const overlays = descriptor?.measured?.visibleOverlays;
    expect(overlays, 'descriptor carries visibleOverlays (canvas context present)').toBeTruthy();
    expect(overlays.restrictionSites.visible).toBe(true);
    const eco = (overlays.restrictionSites.items ?? []).find((s: any) => s.enzyme === 'EcoRI');
    expect(eco, 'the overlapping EcoRI site is enumerated').toBeTruthy();
    expect(eco.start).toBe(site.recognitionStart + 1);
    expect(eco.end).toBe(site.recognitionEnd);
    expect(eco.relation).toBe('selection-contains-feature');
  });

  test('cut sites toggled OFF → visibleOverlays.restrictionSites.visible is false with no items (tri-state)', async ({
    page,
    workspace,
  }) => {
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await page.evaluate(
      (key) => window.localStorage.setItem(key, 'false'),
      `waypoint-enzyme-visible:${documentId}`
    );

    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const site = await firstCutSite(page, entityId, 'EcoRI');
    await activateEnzymes(page, ['EcoRI']);

    await askAiOverSelection(page, entityId, { start: 20, end: site.recognitionStart + 10 });

    const descriptor = await stagedDescriptor(page);
    const overlays = descriptor?.measured?.visibleOverlays;
    expect(
      overlays,
      'descriptor still carries visibleOverlays (canvas context present)'
    ).toBeTruthy();
    expect(overlays.restrictionSites.visible).toBe(false);
    expect('items' in overlays.restrictionSites).toBe(false);
  });

  test('view transformed (reindex) → descriptor OMITS visibleOverlays even with cut sites ON', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    await activateEnzymes(page, ['EcoRI']);

    await patchSequenceTabViewState(page, entityId, { sequenceOriginOffset: 5 });
    await expect.poll(() => tabOriginOffset(page, entityId), { timeout: 5_000 }).toBe(5);

    await askAiOverSelection(page, entityId, { start: 20, end: 160 });

    const descriptor = await stagedDescriptor(page);
    expect(descriptor?.kind).toBe('sequence_region');
    expect(descriptor?.measured, 'measured card present').toBeTruthy();
    expect(descriptor.measured.visibleOverlays).toBeUndefined();
  });

  test('ORFs ON over an overlapping ORF → visibleOverlays.orfs carries the exact 1-idx coords', async ({
    page,
    workspace,
  }) => {
    await page.evaluate(() => {
      window.localStorage.setItem('waypoint-orf-visible', 'true');
      (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    });

    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const seq = await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.getSequenceStore().sequences[id]
          .sequence as string,
      entityId
    );
    const expectedOrfs = findORFs(seq, 100);
    expect(expectedOrfs.length, 'the fixture has detectable ORFs').toBeGreaterThan(0);
    const windowStart = 20;
    const overlappingUpTo = (end: number) =>
      expectedOrfs.filter((o) => o.start <= end && o.end >= windowStart);
    let windowEnd = 160;
    while (windowEnd > windowStart + 30 && overlappingUpTo(windowEnd).length !== 1) windowEnd -= 1;
    const overlapping = overlappingUpTo(windowEnd);
    expect(
      overlapping.length,
      `exactly one detected ORF overlaps [${windowStart},${windowEnd}]`
    ).toBe(1);

    await page.waitForFunction(
      () => {
        const ev = (window as unknown as DesktopTestWindow).__orfDetectorEvents ?? [];
        return ev.some(
          (e: any) => (e.event === 'done' || e.event === 'commit') && (e.count ?? 0) > 0
        );
      },
      null,
      { timeout: 20_000 }
    );

    await patchSequenceTabViewState(page, entityId, { sequenceShowPrimers: false });

    await askAiOverSelection(page, entityId, { start: windowStart, end: windowEnd });

    const descriptor = await stagedDescriptor(page);
    const overlays = descriptor?.measured?.visibleOverlays;
    expect(overlays, 'descriptor carries visibleOverlays (canvas context present)').toBeTruthy();

    expect(overlays.orfs.visible).toBe(true);
    const items = overlays.orfs.items ?? [];
    expect(items.length, 'the overlapping ORF is enumerated').toBeGreaterThan(0);
    for (const item of items) {
      const match = expectedOrfs.find((o) => o.start + 1 === item.start && o.end + 1 === item.end);
      expect(
        match,
        `ORF item ${JSON.stringify(item)} maps to a detected ORF (0-idx incl → +1/+1)`
      ).toBeTruthy();
      expect(item.strand).toBe(match!.strand);
      expect(item.lengthBp).toBe(match!.length);
    }
    const target = overlapping[0];
    const targetItem = items.find(
      (i: any) => i.start === target.start + 1 && i.end === target.end + 1
    );
    expect(targetItem, 'the overlapping ORF is present with exact 1-idx coords').toBeTruthy();

    expect(overlays.primers.visible).toBe(false);
    expect('items' in overlays.primers).toBe(false);
  });

  test('primers ON over an overlapping bound primer → visibleOverlays.primers carries the exact 1-idx coords', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    await createForwardPrimerOverSelection(page, entityId, { start: 20, end: 160 });

    await askAiOverSelection(page, entityId, { start: 20, end: 160 });

    const descriptor = await stagedDescriptor(page);
    const overlays = descriptor?.measured?.visibleOverlays;
    expect(overlays, 'descriptor carries visibleOverlays (canvas context present)').toBeTruthy();

    expect(overlays.primers.visible).toBe(true);
    const items = overlays.primers.items ?? [];
    const primerItem = items.find((p: any) => p.start === 21 && p.end === 161);
    expect(
      primerItem,
      `bound primer enumerated with exact 1-idx coords; items=${JSON.stringify(items)}`
    ).toBeTruthy();
    expect(primerItem.strand).toBe('+');

    expect(overlays.orfs.visible).toBe(false);
    expect('items' in overlays.orfs).toBe(false);
  });
});
