import { defineConfig } from 'vitest/config';

const PIXI_BROWSER_TESTS = [
  'src/react/**/*.test.tsx',
  'src/react/interaction-adapter.frustration.test.ts',
  'src/react/pixi-gc-managed-hash-lifecycle.test.ts',
  'src/react/webgl-camera-handoff.test.ts',
  'src/renderers/pixi/comparison-projection-painter.sequence-window.test.ts',
  'src/renderers/pixi/indexed-cds-empty-window.test.ts',
  'src/renderers/pixi/indexed-cds-lazy-bases.test.ts',
  'src/renderers/pixi/indexed-cds-zoom-parity.test.ts',
  'src/renderers/pixi/indexed-linear-renderer.test.ts',
  'src/renderers/pixi/indexed-transcript-zoom-parity.test.ts',
  'src/renderers/pixi/linear-renderer.comparison-projection.test.ts',
  'src/renderers/pixi/linear-renderer.contact-projection.test.ts',
  'src/renderers/pixi/linear-renderer.overlay-injection.test.ts',
  'src/renderers/pixi/linear-renderer.sequence-read-presentation.test.ts',
  'src/renderers/pixi/linear-renderer.zoom-envelope.test.ts',
  'src/renderers/pixi/linear-tracks/genomic-signal-track-renderer.test.ts',
  'src/renderers/pixi/linear-tracks/sequence-read-track-renderer.presentation.test.ts',
  'src/renderers/pixi/linear-tracks/transcript-track-glyphs.test.ts',
  'src/renderers/pixi/overlays/annotation-invariants.test.ts',
  'src/renderers/pixi/overlays/indexed-annotation-change-decorations.test.ts',
  'src/renderers/pixi/overlays/indexed-annotation-presentation-audit.test.ts',
  'src/renderers/pixi/overlays/indexed-tile-pyramid-controller.test.ts',
  'src/renderers/pixi/overlays/sequence-annotation-overlay.product.test.ts',
  'src/renderers/pixi/overlays/sequence-retained-linear-presenter.test.ts',
  'src/renderers/pixi/shared/pixi-shader-lifecycle.test.ts',
];

export default defineConfig({
  esbuild: {
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment',
  },
  test: {
    projects: [
      {
        esbuild: { jsx: 'automatic' },
        test: {
          name: 'pixi-browser',
          include: PIXI_BROWSER_TESTS,
          environment: 'jsdom',
        },
      },
      {
        test: {
          name: 'renderer-node',
          include: [
            'src/**/*.test.{ts,tsx}',
            ...PIXI_BROWSER_TESTS.map((pattern) => `!${pattern}`),
          ],
          environment: 'node',
        },
      },
    ],
  },
});
