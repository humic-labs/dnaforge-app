import { test, expect } from './scenario-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const CONVERSATION_ID = 'e2e-1689-wide-table';
const WIDE_TABLE = `| Primer | Template | Direction | Sequence | Tm (°C) | GC (%) | Product | Notes |
| :--- | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| pUC19_AmpR_F_long_identifier | pUC19_complete_plasmid | Forward | GCGGCCGCGGCCGCGGCCGCGGCCGC | 72.4 | 81.5 | 1240 bp | **Primary** amplification candidate |
| pUC19_AmpR_R_long_identifier | pUC19_complete_plasmid | Reverse | CGCGGATCCGATCGATCGATCGATCG | 69.8 | 65.4 | 1240 bp | Verify with \`in-silico PCR\` |`;
const DIGEST_TABLE = `| Enzyme | Recognition site | Expected cuts | Fragment 1 | Fragment 2 | Buffer | Incubation |
| --- | --- | ---: | ---: | ---: | --- | --- |
| EcoRI-HF | GAATTC | 1 | 1,842 bp | 3,906 bp | rCutSmart | 37 °C, 15 min |
| HindIII-HF | AAGCTT | 1 | 2,417 bp | 3,331 bp | rCutSmart | 37 °C, 15 min |
| EcoRI-HF + HindIII-HF | Dual digest | 2 | 1,842 bp | 2,417 bp + 1,489 bp | rCutSmart | 37 °C, 15 min |`;

function wideTableChatScenario(): AppScenario {
  return {
    canvas: {
      tabs: [{ type: 'chat', entityId: CONVERSATION_ID, label: 'Chat' }],
      activeTabIndex: 0,
    },
    chat: {
      conversationId: CONVERSATION_ID,
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      messages: [
        {
          id: 'e2e-1689-user',
          role: 'user',
          content: 'Compare these primer candidates.',
          createdAt: 1,
        },
        {
          id: 'e2e-1689-assistant',
          role: 'assistant',
          content: WIDE_TABLE,
          createdAt: 2,
        },
      ],
    },
  };
}

test.describe('chat table rendering @evidence', () => {
  test('representative digest table keeps one copy action and scrolls inside the established chat width', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      canvas: {
        tabs: [{ type: 'chat', entityId: 'e2e-1689-digest-table', label: 'Chat' }],
        activeTabIndex: 0,
      },
      chat: {
        conversationId: 'e2e-1689-digest-table',
        messages: [
          {
            id: 'e2e-1689-digest-assistant',
            role: 'assistant',
            content: DIGEST_TABLE,
            createdAt: 1,
          },
        ],
      },
    });

    const assistantMessage = desktopPage.getByTestId('assistant-message');
    const wrapper = desktopPage.locator('[data-testid="markdown-table-scroll"]');
    const actions = desktopPage.locator('[data-testid="markdown-table-actions"]');
    const messageScroll = desktopPage.getByTestId('chat-messages-scroll');
    await expect(wrapper.getByRole('table')).toBeVisible();
    await expect(actions).toBeVisible();

    const geometry = await desktopPage.evaluate(() => {
      const tableWrapper = document.querySelector<HTMLElement>(
        '[data-testid="markdown-table-scroll"]'
      );
      const chatScroll = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]'
      );
      if (!tableWrapper || !chatScroll) {
        throw new Error('chat table geometry targets were not mounted');
      }
      return {
        wrapperClientWidth: tableWrapper.clientWidth,
        wrapperScrollWidth: tableWrapper.scrollWidth,
        chatClientWidth: chatScroll.clientWidth,
        chatScrollWidth: chatScroll.scrollWidth,
      };
    });

    expect(geometry.wrapperClientWidth).toBeLessThanOrEqual(640);
    expect(geometry.wrapperScrollWidth).toBeGreaterThan(geometry.wrapperClientWidth);
    expect(geometry.chatScrollWidth).toBe(geometry.chatClientWidth);
    await expect(wrapper).toHaveCSS('overflow-x', 'auto');
    await expect(messageScroll).toBeVisible();
    await expect(actions.locator('button[title="Copy"]')).toHaveCount(1);
    await expect(assistantMessage.locator('button[title="Copy"]')).toHaveCount(1);
    await expect(assistantMessage.getByTestId('ai-copy-button')).toHaveCount(0);
  });

  test('wide assistant tables scroll internally without widening the chat column', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(wideTableChatScenario());

    const table = desktopPage.locator('[data-testid="assistant-message"] table');
    const wrapper = desktopPage.locator('[data-testid="markdown-table-scroll"]');
    const messageScroll = desktopPage.locator('[data-testid="chat-messages-scroll"]');

    await expect(table).toBeVisible();
    await expect(table.locator('th')).toHaveCount(8);
    await expect(table.locator('td')).toHaveCount(16);

    const geometry = await desktopPage.evaluate(() => {
      const tableWrapper = document.querySelector<HTMLElement>(
        '[data-testid="markdown-table-scroll"]'
      );
      const chatScroll = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]'
      );
      if (!tableWrapper || !chatScroll) {
        throw new Error('chat table geometry targets were not mounted');
      }
      return {
        wrapperClientWidth: tableWrapper.clientWidth,
        wrapperScrollWidth: tableWrapper.scrollWidth,
        chatClientWidth: chatScroll.clientWidth,
        chatScrollWidth: chatScroll.scrollWidth,
      };
    });

    expect(geometry.wrapperScrollWidth).toBeGreaterThan(geometry.wrapperClientWidth);
    expect(geometry.chatScrollWidth).toBe(geometry.chatClientWidth);
    // eslint-disable-next-line no-console
    console.info(`[E2E-1689 geometry] ${JSON.stringify(geometry)}`);
    await expect(wrapper).toHaveCSS('overflow-x', 'auto');
    await expect(messageScroll).toBeVisible();
  });
});
