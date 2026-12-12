const { readFileSync } = require('node:fs');
const { createRequire, registerHooks } = require('node:module');
const { fileURLToPath, pathToFileURL } = require('node:url');

const playwrightRequire = createRequire(require.resolve('@playwright/test'));
const installedSource = /\/node_modules\/@waypoint\/[^/]+\/src\/.+\.tsx?$/u;

module.exports = function installedSourceMetadata({ types }) {
  return {
    visitor: {
      MetaProperty(path, state) {
        if (path.node.meta.name !== 'import' || path.node.property.name !== 'meta') return;
        if (!state.importMeta) {
          const scope = path.scope.getProgramParent();
          state.importMeta = scope.generateUidIdentifier('importMeta');
          scope.push({
            id: state.importMeta,
            init: types.valueToNode({ url: pathToFileURL(state.filename).href }),
            kind: 'const',
          });
        }
        path.replaceWith(types.cloneNode(state.importMeta));
      },
    },
  };
};

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !installedSource.test(url)) return nextLoad(url, context);

    const { babelTransform } = playwrightRequire('playwright/lib/transform/babelBundle');
    const plugins = [[__filename]];
    if (url.endsWith('.tsx')) {
      plugins.push([require.resolve('@babel/plugin-transform-react-jsx'), { runtime: 'classic' }]);
    }
    const { code } = babelTransform(
      readFileSync(new URL(url), 'utf8'),
      fileURLToPath(url),
      false,
      plugins,
      []
    );
    return { format: 'commonjs', source: code, shortCircuit: true };
  },
});
