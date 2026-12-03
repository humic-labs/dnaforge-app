import { platform } from '../platform';
import {
  pathIsAtOrUnder,
  pathRelativeToBoundary,
  stripTrailingSep,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { escapeLikeWildcards } from './catalog-reference-search';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
  stripSequenceProductExtension,
} from './sequence-package';
import { SEQUENCE_PACKAGE_FILE_KIND_ALIASES } from './sequence-package-contract';

export interface CurrentFileByFilename {
  path: string;
  contentHash: string | null;
  objectUuid: string | null;
  entityId: string;
}

interface Row {
  path: string;
  relative_path: string | null;
  content_hash: string | null;
  object_uuid: string | null;
  entity_id: string;
}

export async function findCurrentFilesByFilename(
  filenameOrPath: string,
  workspaceRoot: string | null
): Promise<CurrentFileByFilename[]> {
  if (!filenameOrPath || !workspaceRoot) return [];

  const basename = filenameOrPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  if (!basename) return [];

  const root = stripTrailingSep(workspaceRoot);

  const rows = await platform().db.select<Row[]>(
    `SELECT path, relative_path, content_hash, object_uuid, entity_id
       FROM catalog_entity_files
      WHERE status = 'current'
        AND path LIKE ? ESCAPE '\\'
      ORDER BY path`,
    [`%/${escapeLikeWildcards(basename)}`]
  );
  const packageRows = await findCurrentPackagesWithProduct(basename, root);

  return [...rows, ...packageRows].flatMap((row) => {
    if (!pathIsAtOrUnder(row.path, root)) return [];
    const relative = row.relative_path ?? pathRelativeToBoundary(row.path, root);
    if (!relative) return [];
    return [
      {
        path: relative,
        contentHash: row.content_hash,
        objectUuid: row.object_uuid,
        entityId: row.entity_id,
      },
    ];
  });
}

async function findCurrentPackagesWithProduct(productFile: string, root: string): Promise<Row[]> {
  const stem = stripSequenceProductExtension(productFile);
  if (!stem || stem === productFile) return [];

  const kinds = SEQUENCE_PACKAGE_FILE_KIND_ALIASES.map(() => '?').join(', ');
  const rows = await platform().db.select<Row[]>(
    `SELECT path, relative_path, content_hash, object_uuid, entity_id
       FROM catalog_entity_files
      WHERE status = 'current'
        AND file_kind IN (${kinds})
        AND path LIKE ? ESCAPE '\\'
      ORDER BY path`,
    [...SEQUENCE_PACKAGE_FILE_KIND_ALIASES, `%/${escapeLikeWildcards(stem)}`]
  );
  const inRoot = rows.filter((row) => pathIsAtOrUnder(row.path, root));
  const products = await Promise.all(inRoot.map((row) => packageProductFile(row.path)));
  return inRoot.filter((_, index) => products[index] === productFile);
}

async function packageProductFile(packageRoot: string): Promise<string | null> {
  try {
    const raw = await platform().fs.readTextFile(sequencePackagePaths(packageRoot).metaPath);
    return parseSequencePackageDocument(raw).product.file;
  } catch {
    return null;
  }
}
