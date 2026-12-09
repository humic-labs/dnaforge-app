export function notebookCatalogRecord(id: string, name: string, workspaceRoot: string) {
  return {
    id,
    type: 'notebook',
    name,
    locator: `entity://page/${id}`,
    storageType: 'database',
    workspaceRoot,
  } as const;
}

export function designCatalogRecord(
  id: string,
  name: string,
  workspaceRoot: string,
  storageType: 'database' | 'localStorage' = 'database'
) {
  return {
    id,
    type: 'design',
    name,
    locator: `entity://design/${id}`,
    storageType,
    workspaceRoot,
  } as const;
}
