import { useEffect, useState } from 'react';
import { platform } from '../../platform';
import { subscribeRegistryChanged } from '../../shared/registry-events';
import { encodeInlineReferenceDeclaration } from '../../shared/inline-reference-codec';
import type { EntityColorContext } from '../../shared/entity-color-family';
import type { ResolvedProjectResourceReference } from '../../shared/project-resource-reference';
import { gitLocatorParts } from '../../features/ai/references/inline/origin';

const GENERIC_TYPES = new Set(['file', 'text']);
const UNSPECIFIC_TYPES = new Set(['file', 'text', 'directory', 'folder']);

export function catalogReferenceType(
  declaredType: string,
  catalogType: string | null | undefined
): string {
  return catalogType && GENERIC_TYPES.has(declaredType) && !UNSPECIFIC_TYPES.has(catalogType)
    ? catalogType
    : declaredType;
}

export function workspaceResourceHref(
  target: string | { root: string; segments: readonly string[] } | null | undefined
): string | null {
  const parts = typeof target === 'string' ? gitLocatorParts(target) : target;
  if (!parts) return null;
  try {
    return encodeInlineReferenceDeclaration({
      kind: 'workspace-path',
      root: parts.root,
      segments: [...parts.segments],
    });
  } catch {
    return null;
  }
}

function projectResourceResolver():
  | ((href: string) => Promise<ResolvedProjectResourceReference>)
  | undefined {
  try {
    return platform().fs?.resolveProjectResourceReference;
  } catch {
    return undefined;
  }
}

interface CatalogResourceType {
  pending: boolean;
  entityType?: string;
  iconContext?: EntityColorContext;
}

export function useCatalogResourceType(
  declaredType: string,
  href: string | null | undefined
): CatalogResourceType {
  const lookup = href && GENERIC_TYPES.has(declaredType) ? href : null;
  const [state, setState] = useState<{
    href: string;
    entityType: string | null;
    iconContext?: EntityColorContext;
  }>();
  useEffect(() => {
    if (!lookup) return;
    const resolve = projectResourceResolver();
    if (!resolve) {
      setState({ href: lookup, entityType: null });
      return;
    }
    let current = true;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void Promise.resolve()
        .then(() => resolve(lookup))
        .then(
          (resource) => ({
            href: lookup,
            entityType: resource?.entityType ?? null,
            iconContext: resource?.iconContext,
          }),
          () => ({ href: lookup, entityType: null })
        )
        .then((next) => {
          if (current && request === generation) setState(next);
        });
    };
    refresh();
    const unsubscribe = subscribeRegistryChanged(refresh);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [lookup]);
  if (!lookup) return { pending: false };
  if (state?.href !== lookup) return { pending: true };
  const entityType = catalogReferenceType(declaredType, state.entityType);
  return entityType === declaredType
    ? { pending: false }
    : { pending: false, entityType, iconContext: state.iconContext };
}
