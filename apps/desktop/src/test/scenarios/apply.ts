import { vi } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import {
  applyScenarioCanvasLayout,
  applyScenarioWorkspace,
  resetScenarioWorkspace,
} from './apply-workspace';
import { useDesignStore } from '../../features/design/store';
import { useRichSequenceClipboardStore } from '../../features/sequence-clipboard/store';
import type { SequenceDesign } from '../../features/design/types';
import { useSequenceStore } from '../../features/sequence/store';
import { _resetToolboxState } from '../../hooks/useToolboxStatus';
import { setMockFileContent, clearFileTree } from '../platform-mocks';
import { applyAlignmentScenario, resetAlignmentScenarioState } from './apply-alignment';
import type { AppScenario } from './types';

export function resetAllStores(): void {
  _resetToolboxState();

  applyScenarioCanvasLayout({ tabs: [] });

  useSequenceStore.getState().clearAll();

  useDesignStore.setState({
    designs: {},
    activeDesignId: null,
    pendingDispatchId: null,
  });
  useRichSequenceClipboardStore.getState().clear();

  resetScenarioWorkspace();

  resetAlignmentScenarioState();

  clearFileTree();
}

export function applyScenario(scenario: AppScenario): void {
  resetAllStores();

  if (scenario.sidecar) {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => scenario.sidecar,
    });
  }

  if (scenario.canvas) applyScenarioCanvasLayout(scenario.canvas);

  if (scenario.sequences) {
    for (const [documentId, sequence] of Object.entries(scenario.sequences)) {
      useSequenceStore.getState().setSequence(documentId, sequence);
    }
  }

  if (scenario.designs) {
    useDesignStore.setState({
      designs: normalizeScenarioDesigns(scenario.designs.designs),
      activeDesignId: scenario.designs.activeDesignId ?? null,
      pendingDispatchId: scenario.designs.pendingDispatchId ?? null,
    });
    const clipboard = useRichSequenceClipboardStore.getState();
    if (scenario.designs.lastCopied) {
      clipboard.setCopiedRegion(scenario.designs.lastCopied);
    } else {
      clipboard.clear();
    }
  }

  if (scenario.files) {
    for (const [path, content] of Object.entries(scenario.files)) {
      setMockFileContent(path, content);
    }
  }

  if (scenario.assets) {
    const wpAssetsPath =
      process.env.WP_ASSETS_PATH ?? resolve(__dirname, '../../../../../../wp-assets');
    for (const asset of scenario.assets) {
      const fullPath = resolve(wpAssetsPath, asset.wpAssetsPath);
      if (existsSync(fullPath)) {
        const content = readFileSync(fullPath, 'utf-8');
        setMockFileContent(asset.mountPath, content);
      } else {
        console.warn(`[applyScenario] wp-assets file not found: ${fullPath}`);
      }
    }
  }

  if (scenario.workspace) applyScenarioWorkspace(scenario.workspace);

  if (scenario.alignment) {
    applyAlignmentScenario(scenario.alignment);
  }
}

function normalizeScenarioDesigns(
  designs: Record<string, SequenceDesign>
): Record<string, SequenceDesign> {
  return Object.fromEntries(
    Object.entries(designs).map(([id, design]) => [
      id,
      {
        ...design,
        createdAt: new Date(design.createdAt),
        updatedAt: new Date(design.updatedAt),
      },
    ])
  );
}
