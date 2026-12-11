export const INDEXED_TRACK_DEV_OPTIMIZE_DEPS = ['@gmod/bbi', 'generic-filehandle2'] as const;

export const RENDERER_DEV_OPTIMIZE_DEPS = [
  'molstar/lib/mol-data/int',
  'molstar/lib/mol-math/linear-algebra/3d',
  'molstar/lib/mol-model/loci',
  'molstar/lib/mol-model/structure',
  'molstar/lib/mol-model/structure/structure/element/bundle',
  'molstar/lib/mol-plugin-state/helpers/structure-representation-params',
  'molstar/lib/mol-plugin-state/transforms',
  'molstar/lib/mol-plugin/context',
  'molstar/lib/mol-plugin/spec',
  'molstar/lib/mol-script/language/builder',
  'molstar/lib/mol-script/language/expression',
  'molstar/lib/mol-script/script',
  'molstar/lib/mol-script/transpilers/pymol/parser',
  'molstar/lib/mol-util/color',
  ...INDEXED_TRACK_DEV_OPTIMIZE_DEPS,
] as const;
