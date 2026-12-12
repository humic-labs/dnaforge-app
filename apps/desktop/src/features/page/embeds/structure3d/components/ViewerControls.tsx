'use client';

import { UI_COMPACT_FIELD_LABEL_CLASS } from '../../../../../components/ui/styles';

import { StructureColorSelect } from './StructureColorSelect';

import { memo } from 'react';
import type {
  Structure3dColorMode,
  ViewRecipe,
  StructureScene,
  StructureComplexMember,
  StructureViewState,
  StructureSideChainVisualizationState,
} from '../types';
import { getColorOptions, type StructureScoreContext } from '../utils/structureScoreState';
import { ViewRecipeDropdown } from './ViewRecipeDropdown';
import { StructureFocusSelect } from './StructureFocusSelect';
import { visualLayersForView } from '../utils/viewLayerOverrides';

import type { ProteinExtensionView } from '../hooks/useProteinExtensionView';

interface ViewerControlsProps {
  proteinExtensions?: ProteinExtensionView;
  colorMode: Structure3dColorMode;
  showWater: boolean;
  spin: boolean;
  source: string | StructureScoreContext;
  activeRecipeId?: string | null;
  viewRecipes?: ViewRecipe[];
  scene?: StructureScene;
  view?: StructureViewState;
  focusableMembers?: StructureComplexMember[];
  sideChains?: StructureSideChainVisualizationState;
  onColorModeChange: (value: Structure3dColorMode) => void;
  onShowWaterChange: (value: boolean) => void;
  onSpinChange: (value: boolean) => void;
  onVisibleBackboneSideChainsChange?: (value: boolean) => void;
  onSelectRecipe: (recipe: ViewRecipe) => void;
  onFocusMemberChange?: (memberId: string) => void;
}

export const ViewerControls = memo(function ViewerControls({
  proteinExtensions,
  colorMode,
  showWater,
  spin,
  source,
  activeRecipeId,
  viewRecipes,
  scene,
  view,
  focusableMembers,
  sideChains,
  onColorModeChange,
  onShowWaterChange,
  onSpinChange,
  onVisibleBackboneSideChainsChange,
  onSelectRecipe,
  onFocusMemberChange,
}: ViewerControlsProps) {
  const colorOptions = getColorOptions(source);
  const focusMembers = focusableMembers ?? scene?.members ?? [];
  const visualLayers = view ? visualLayersForView(view) : [];
  const showFocusControl =
    focusMembers.length > 1 &&
    !!onFocusMemberChange &&
    visualLayers.some((layer) => layerTargetsActiveFocus(layer.target));
  const activeFocusMemberId = scene?.activeFocus?.memberId ?? scene?.queryAnchor.memberId ?? '';

  return (
    <div className="flex-1 min-w-0 p-2 flex flex-col gap-3 overflow-y-clip">
      <ViewRecipeDropdown
        extensions={proteinExtensions}
        activeRecipeId={activeRecipeId ?? null}
        activeRecipeNameFallback={view?.recipe.name}
        recipes={viewRecipes ?? []}
        onSelectRecipe={onSelectRecipe}
      />

      {showFocusControl && (
        <StructureFocusSelect
          members={focusMembers}
          activeMemberId={activeFocusMemberId}
          onFocusMemberChange={onFocusMemberChange}
        />
      )}

      <div className="flex flex-col gap-1">
        <span className={UI_COMPACT_FIELD_LABEL_CLASS}>Color</span>
        <StructureColorSelect
          extensions={proteinExtensions}
          label="Structure color mode"
          value={colorMode}
          onChange={onColorModeChange}
        >
          {colorOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </StructureColorSelect>
      </div>

      <div className="flex flex-col gap-1.5 mt-2">
        <label className="flex items-center gap-1.5 text-xs text-fg-muted cursor-pointer">
          <input
            type="checkbox"
            checked={showWater}
            onChange={(e) => onShowWaterChange(e.target.checked)}
            className="w-3 h-3 rounded border-border"
          />
          Water
        </label>
        <label className="flex items-center gap-1.5 text-xs text-fg-muted cursor-pointer">
          <input
            type="checkbox"
            checked={spin}
            onChange={(e) => onSpinChange(e.target.checked)}
            className="w-3 h-3 rounded border-border"
          />
          Spin
        </label>
        {onVisibleBackboneSideChainsChange && (
          <label className="flex items-center gap-1.5 text-xs text-fg-muted cursor-pointer">
            <input
              type="checkbox"
              checked={sideChains?.visibleBackbones === true}
              onChange={(e) => onVisibleBackboneSideChainsChange(e.target.checked)}
              className="w-3 h-3 rounded border-border"
              data-testid="structure-visible-backbone-sidechains-toggle"
            />
            Side chains
          </label>
        )}
      </div>
    </div>
  );
});

function layerTargetsActiveFocus(target: ViewRecipe['layers'][number]['target']): boolean {
  if (target.kind === 'active-focus') return true;
  if (target.kind === 'ligand' && target.near) return layerTargetsActiveFocus(target.near);
  return false;
}
