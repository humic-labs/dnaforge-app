import { createElement } from 'react';
import { WebFileIcon } from '../../../../components/icons/glyphs';
import { embedRegistry } from '../registry';
import type { SlashCommandDefinition } from '../types';
import { InteractiveArtifactRenderer } from './Renderer';

export const interactiveArtifactEmbed: SlashCommandDefinition = {
  type: 'interactive-artifact',
  version: 1,
  label: 'Interactive plot',
  icon: createElement(WebFileIcon, { className: 'w-4 h-4' }),
  keywords: ['plot', 'heatmap', 'chart', 'interactive', 'artifact', 'html'],

  Renderer: InteractiveArtifactRenderer,

  picker: {
    stages: [],
    size: 'md',
    onComplete: () => ({
      nodeType: 'embed',
      embedType: 'interactive-artifact',
      refId: `interactive-artifact-${Date.now()}`,
      data: {},
    }),
  },
};

embedRegistry.register(interactiveArtifactEmbed);
