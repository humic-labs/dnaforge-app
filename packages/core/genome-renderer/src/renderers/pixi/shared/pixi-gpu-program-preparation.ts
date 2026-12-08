import { Graphics, Rectangle, Shader, type GlProgram, type Renderer } from 'pixi.js';

import { destroyLayerShader } from './pixi-shader-lifecycle';

export interface PixiGpuProgramPreparationRenderer {
  readonly shader: {
    bind(shader: Shader, skipSync?: boolean): void;
    resetState(): void;
  };
}

export function prepareSharedPixiGpuPrograms(
  renderer: PixiGpuProgramPreparationRenderer,
  programs: readonly GlProgram[]
): void {
  const shaders = programs.map((glProgram) => new Shader({ glProgram, resources: {} }));
  try {
    for (const shader of shaders) renderer.shader.bind(shader, true);
  } finally {
    renderer.shader.resetState();
    for (const shader of shaders) destroyLayerShader(shader);
  }
}

export function prepareUnbatchedGraphicsPipeline(renderer: Renderer): void {
  const graphics = new Graphics();
  graphics.context.batchMode = 'no-batch';
  graphics.rect(0, 0, 1, 1).fill(0xffffff);
  try {
    renderer.generateTexture({ target: graphics, frame: new Rectangle(0, 0, 1, 1) }).destroy(true);
  } finally {
    graphics.destroy({ context: true });
  }
}
