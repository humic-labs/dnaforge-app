import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ELECTRON_APPLICATION_ROOT } from './electron-application-paths';

interface Tool {
  name: string;
  inputSchema: { properties: Record<string, unknown> };
}

const { tools } = JSON.parse(
  readFileSync(
    join(ELECTRON_APPLICATION_ROOT, 'packages/core/agent-tools/renderer-tool-manifest.json'),
    'utf8'
  )
) as { tools: Tool[] };

function readbackOption(toolName: string, key: 'detail' | 'includeScene') {
  const tool = tools.find((entry) => entry.name === toolName);
  if (!tool) throw new Error(`Unknown application tool ${toolName}`);
  return Object.hasOwn(tool.inputSchema.properties, key)
    ? { [key]: key === 'detail' ? 'full' : true }
    : {};
}

export const molecularReadback = {
  sceneDocument: readbackOption('mol_get_scene', 'includeScene'),
  sceneDetails: readbackOption('mol_get_scene', 'detail'),
  appliedSceneDetails: readbackOption('mol_apply_scene', 'detail'),
  viewerDetails: readbackOption('mol_get_state', 'detail'),
  structureDetails: readbackOption('mol_list_structures', 'detail'),
  catalogDetails: readbackOption('mol_structures', 'detail'),
};
