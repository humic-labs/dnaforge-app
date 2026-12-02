import { throwStructureError } from './errors';
import type { StructureRef } from '../../structure-drawer/public/types/structure-drawer';
import type {
  Structure3dAttrs,
  Structure3dSource,
} from '../../page/public/embeds/structure3d/types';
import { getStructureKey } from '../../page/public/embeds/structure3d/viewerCache';
import { getMolstarPropsFromAttrs } from '../../page/public/embeds/structure3d/utils/molstarPropsUtils';
import { structureKeyOverrideForAttrs } from '../../page/public/embeds/structure3d/utils/structureSourceIdentity';
import type { StructureSourceInput } from './contracts';

export const URL_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'files.rcsb.org',
  'models.rcsb.org',
  'alphafold.ebi.ac.uk',
  'modelarchive.org',
]);

export type OpenTabSourceRef =
  | StructureRef
  | { kind: 'data'; format: 'pdb' | 'cif'; byteLength: number };

export function assertAllowedStructureUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throwStructureError('URL_NOT_ALLOWED', 'Structure URL is invalid.', { url });
  }

  if (parsed.protocol !== 'https:') {
    throwStructureError('URL_NOT_ALLOWED', 'Structure URLs must use https.', { url });
  }

  if (parsed.username || parsed.password) {
    throwStructureError('URL_NOT_ALLOWED', 'Structure URLs must not contain credentials.', {
      url,
    });
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    throwStructureError('URL_NOT_ALLOWED', 'Structure URLs must use the default HTTPS port.', {
      url,
    });
  }

  const host = parsed.hostname.toLowerCase();
  if (!URL_ALLOWED_HOSTS.has(host)) {
    throwStructureError('URL_NOT_ALLOWED', 'Structure URL host is not allow-listed.', { url });
  }
}

export function labelFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname;
  } catch {
    return 'Structure URL';
  }
}

export function attrsForStructure(
  structure: Exclude<StructureSourceInput, { kind: 'file' }>,
  label?: string
): Structure3dAttrs {
  switch (structure.kind) {
    case 'pdb': {
      const pdbId = structure.pdbId.toUpperCase();
      return {
        id: getStructureKey(pdbId),
        source: 'pdb',
        sourceId: pdbId,
        providerIdentityKey: `RCSB:${pdbId}:ENTRY`,
        pdbId,
        label: label ?? pdbId,
      };
    }
    case 'uniprot': {
      const accession = structure.accession.toUpperCase();
      return {
        id: getStructureKey(undefined, accession),
        source: 'alphafold',
        sourceId: accession,
        uniprotId: accession,
        label: label ?? accession,
      };
    }
    case 'url':
      assertAllowedStructureUrl(structure.url);
      return {
        id: getStructureKey(undefined, undefined, structure.url),
        source: 'url',
        sourceId: structure.url,
        url: structure.url,
        label: label ?? labelFromUrl(structure.url),
      };
    case 'data':
      return {
        id: getStructureKey(undefined, undefined, undefined, structure.data),
        source: 'file',
        sourceId: structure.data,
        label: label ?? `Inline ${structure.format.toUpperCase()}`,
      };
  }
}

export function viewerIdForAttrs(attrs: Structure3dAttrs): string {
  const override = structureKeyOverrideForAttrs(attrs);
  if (override) return override;
  const source = (attrs.source ?? (attrs.uniprotId ? 'alphafold' : attrs.pdbId ? 'pdb' : 'url')) as
    | Structure3dSource
    | undefined;
  const props = source ? getMolstarPropsFromAttrs(source, attrs) : {};
  return getStructureKey(
    props.pdbId,
    props.uniprotId,
    props.url,
    props.structureData,
    props.structureIdentity,
    undefined,
    props.coordinateModel
  );
}

function normalizePdbSourceId(sourceId: string | undefined): string | undefined {
  if (!sourceId) return undefined;
  const scoped = sourceId.match(/^RCSB:([0-9][A-Z0-9]{3}):ENTRY/i);
  if (scoped) return scoped[1].toUpperCase();
  return sourceId.toUpperCase();
}

export function sourceRefForAttrs(attrs: Structure3dAttrs): StructureRef | null {
  const source = attrs.source as Structure3dSource | undefined;
  if (source === 'pdb' || attrs.pdbId) {
    const pdbId = attrs.pdbId || normalizePdbSourceId(attrs.sourceId);
    if (typeof pdbId !== 'string') return null;
    return {
      kind: 'pdb',
      pdbId,
      providerIdentityKey: attrs.providerIdentityKey,
      pdbEntityId: attrs.pdbEntityId,
      labelAsymIds: attrs.labelAsymIds,
      authAsymIds: attrs.authAsymIds,
      assemblyId: attrs.assemblyId,
    };
  }
  if (source === 'alphafold' || attrs.uniprotId) {
    const accession = attrs.accession || attrs.uniprotId || attrs.sourceId;
    if (typeof accession !== 'string') return null;
    return {
      kind: 'uniprot',
      accession,
      providerIdentityKey: attrs.providerIdentityKey,
      fragment: attrs.fragment,
      version: attrs.version,
      modelId: attrs.modelId,
    };
  }
  if (source === 'url' || attrs.url) {
    const url = attrs.sourceId || attrs.url;
    return typeof url === 'string' ? { kind: 'url', url } : null;
  }
  return null;
}

export function sourceRefForOpenTab(
  structure: StructureSourceInput,
  attrs: Structure3dAttrs
): OpenTabSourceRef | null {
  if (structure.kind === 'data') {
    return {
      kind: 'data',
      format: structure.format,
      byteLength: new TextEncoder().encode(structure.data).byteLength,
    };
  }
  return sourceRefForAttrs(attrs);
}

export function listedSourceId(attrs: Structure3dAttrs): string | null {
  if (attrs.source === 'file') return null;
  return typeof attrs.sourceId === 'string' ? attrs.sourceId : null;
}
