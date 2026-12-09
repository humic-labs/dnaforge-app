import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createEntityReference: vi.fn(),
  openChatTab: vi.fn(() => ({ conversationId: 'conv-1' })),
  setPendingAskAiPicker: vi.fn(),
  setPendingDraft: vi.fn(),
  panels: {} as Record<
    string,
    { tabs: Array<{ id: string; type: string; entityId: string; label: string }> }
  >,
  focusedPanelId: 'panel-1' as string | null,
  folders: [] as Array<{ path: string; name: string }>,
}));

vi.mock('../../db/entity-references', () => ({
  createEntityReference: mocks.createEntityReference,
}));

vi.mock('../../stores/workspaceStore', () => ({
  getCurrentWorkspaceScope: () => 'workspace-scope',
  useWorkspaceStore: {
    getState: () => ({ folders: mocks.folders }),
  },
}));

vi.mock('../canvas/public/canvas-store', () => ({
  useCanvasStore: {
    getState: () => ({
      panels: mocks.panels,
      focusedPanelId: mocks.focusedPanelId,
      openChatTab: mocks.openChatTab,
    }),
  },
}));

vi.mock('./hooks/useChat', () => ({
  useChatStore: {
    getState: () => ({
      setPendingAskAiPicker: mocks.setPendingAskAiPicker,
      setPendingDraft: mocks.setPendingDraft,
    }),
  },
}));

import { askAiAboutTabularFile, askAiToColorSequenceFromData } from './ask-ai-about-workspace-file';

describe('ask-ai-about-workspace-file', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.folders = [{ path: '/ws/ecoli-project', name: 'ecoli-project' }];
    mocks.panels = {};
    mocks.focusedPanelId = 'panel-1';
    mocks.createEntityReference.mockImplementation(async (params: Record<string, unknown>) => ({
      id: 'ref-1',
      ...params,
    }));
  });

  it('attaches a canonical file reference and names an open companion sequence in the table Ask AI handoff', async () => {
    mocks.panels = {
      'panel-1': {
        tabs: [
          {
            id: 't1',
            type: 'sequence',
            entityId: '/ws/ecoli-project/MG1655_ecoli.gb',
            label: 'MG1655_ecoli',
          },
          {
            id: 't2',
            type: 'file',
            entityId: '/ws/ecoli-project/deseq2.csv',
            label: 'deseq2.csv',
          },
        ],
      },
    };

    await askAiAboutTabularFile({
      filePath: '/ws/ecoli-project/deseq2.csv',
      anchor: { x: 100, y: 200 },
    });

    expect(mocks.createEntityReference).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'file',
        displayLabel: 'deseq2.csv',
        locator: 'git://ecoli-project/deseq2.csv',
        workspaceRootPath: '/ws/ecoli-project',
      })
    );
    expect(mocks.setPendingAskAiPicker).toHaveBeenCalledWith(
      expect.objectContaining({
        contextKind: 'table',
        chatWorkspacePath: '/ws/ecoli-project',
        seedText:
          'Color MG1655_ecoli annotations from deseq2.csv and build a linked interactive plot',
        anchor: { x: 100, y: 200 },
        sourcePanelId: 'panel-1',
      })
    );
  });

  it('attaches a sequence reference and names an open CSV table in the sequence Color from data handoff', async () => {
    mocks.panels = {
      'panel-1': {
        tabs: [
          {
            id: 't1',
            type: 'file',
            entityId: '/ws/ecoli-project/deseq2.csv',
            label: 'deseq2.csv',
          },
        ],
      },
    };

    await askAiToColorSequenceFromData({
      filePath: '/ws/ecoli-project/MG1655_ecoli.gb',
      displayLabel: 'MG1655_ecoli',
      anchor: { x: 50, y: 60 },
    });

    expect(mocks.createEntityReference).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'sequence',
        displayLabel: 'MG1655_ecoli',
        locator: 'git://ecoli-project/MG1655_ecoli.gb',
        workspaceRootPath: '/ws/ecoli-project',
      })
    );
    expect(mocks.setPendingAskAiPicker).toHaveBeenCalledWith(
      expect.objectContaining({
        contextKind: 'sequence',
        seedText:
          'Color MG1655_ecoli annotations using deseq2.csv and build a linked interactive plot',
      })
    );
  });

  it('falls back to a focused chat draft when the file is outside open workspace folders', async () => {
    await askAiAboutTabularFile({ filePath: '/outside/data.csv' });

    expect(mocks.createEntityReference).not.toHaveBeenCalled();
    expect(mocks.openChatTab).toHaveBeenCalledTimes(1);
    expect(mocks.setPendingDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        references: [],
        text: 'Analyze data.csv and build a linked interactive plot',
      })
    );
  });
});
