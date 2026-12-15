import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const PROFILE_PATH = 'scripts/reference-approval-profiles.json';
const PROFILE_DIGEST = '09750c135f9f1b0d9aaecd5d40eff1adaf5898adb524cb57296b5968da504f67';
const SOURCE_PATHS = {
  policy: 'apps/desktop/src/features/ai/orchestration/hosted-policy-tools.ts',
  lookup: 'apps/desktop/src/features/agent-bridge/renderer-tools.ts',
  manifest: 'packages/core/agent-tools/renderer-tool-manifest.json',
};
const EFFECTS_POLICY =
  "export function hostedToolRequiresUserApproval(toolName: string): boolean { const tool = getAllowedRendererTool(toolName); if (tool === null) return true; return tool.effects.includes('mutating'); }";
const LEGACY_LOOKUP =
  'export function getAllowedRendererTool(toolName: string): RendererToolDefinition | null { return ALLOWED_RENDERER_TOOLS[toolName as keyof typeof ALLOWED_RENDERER_TOOLS] ?? null; }';
const CAPABILITY_POLICY =
  "export function hostedToolRequiresUserApproval(toolName: string): boolean { const tool = getAllowedRendererTool(toolName); if (tool === null) return true; return tool.required_capabilities.some( (capability) => capability === 'finalize-protocol' || capability === 'finalize-assembly' ); }";
const OWN_LOOKUP =
  'export function getAllowedRendererTool(toolName: string): RendererToolDefinition | null { return Object.prototype.hasOwnProperty.call(ALLOWED_RENDERER_TOOLS, toolName) ? ALLOWED_RENDERER_TOOLS[toolName as keyof typeof ALLOWED_RENDERER_TOOLS] : null; }';
const normalize = (value) =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : null;
const blob = (bytes) =>
  createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readLegacyReferenceApprovalPolicy(directory = process.cwd()) {
  let root = resolve(directory);
  while (!existsSync(join(root, 'pnpm-workspace.yaml'))) {
    const parent = dirname(root);
    if (parent === root)
      throw new Error('Verified legacy reference policy source root is unavailable.');
    root = parent;
  }
  const profileBytes = readFileSync(join(root, PROFILE_PATH));
  const profiles = JSON.parse(profileBytes.toString('utf8'));
  if (createHash('sha256').update(JSON.stringify(profiles)).digest('hex') !== PROFILE_DIGEST) {
    throw new Error('Verified legacy reference policy metadata differs.');
  }
  if (!Array.isArray(profiles) || profiles.length !== 2) {
    throw new Error('Verified legacy reference policy metadata is malformed.');
  }
  const sources = Object.fromEntries(
    Object.entries(SOURCE_PATHS).map(([key, path]) => {
      const bytes = readFileSync(join(root, path));
      return [key, { bytes, blob: blob(bytes) }];
    })
  );
  const matches = profiles.filter((profile) => {
    if (!object(profile) || !['frozen', 'modern'].includes(profile.label)) {
      throw new Error('Verified legacy reference policy profile is malformed.');
    }
    for (const [key, path] of Object.entries(SOURCE_PATHS)) {
      if (profile[`${key}Path`] !== path || !/^[a-f0-9]{40}$/u.test(profile[`${key}Blob`] ?? '')) {
        throw new Error('Verified legacy reference policy source declaration differs.');
      }
    }
    if (
      ![EFFECTS_POLICY, CAPABILITY_POLICY].includes(normalize(profile.accessorSource)) ||
      ![LEGACY_LOOKUP, OWN_LOOKUP].includes(normalize(profile.lookupSource))
    ) {
      throw new Error('Verified legacy reference policy semantics differ.');
    }
    return Object.keys(SOURCE_PATHS).every((key) => profile[`${key}Blob`] === sources[key].blob);
  });
  if (matches.length !== 1)
    throw new Error('Source does not match exactly one verified legacy reference policy.');
  const profile = matches[0];
  if (
    !sources.policy.bytes.toString('utf8').includes(profile.accessorSource) ||
    !sources.lookup.bytes.toString('utf8').includes(profile.lookupSource)
  ) {
    throw new Error('Verified legacy reference policy declarations are unavailable.');
  }
  const manifest = JSON.parse(sources.manifest.bytes.toString('utf8'));
  if (!object(manifest) || !Array.isArray(manifest.tools)) {
    throw new Error('Verified legacy reference manifest is malformed.');
  }
  const declarations = manifest.tools.filter(
    (entry) => object(entry) && entry.name === 'create_reference'
  );
  if (
    declarations.length !== 1 ||
    !isDeepStrictEqual(declarations[0], profile.createReferenceDeclaration)
  ) {
    throw new Error('Verified legacy reference declaration differs.');
  }
  const effects = declarations[0].effects;
  if (!Array.isArray(effects) || !effects.every((effect) => typeof effect === 'string')) {
    throw new Error('Verified legacy reference effects are malformed.');
  }
  if (normalize(profile.accessorSource) === EFFECTS_POLICY) return effects.includes('mutating');
  const capabilities = declarations[0].required_capabilities;
  if (
    !Array.isArray(capabilities) ||
    !capabilities.every((capability) => typeof capability === 'string')
  ) {
    throw new Error('Verified legacy reference capabilities are malformed.');
  }
  return capabilities.some(
    (capability) => capability === 'finalize-protocol' || capability === 'finalize-assembly'
  );
}
