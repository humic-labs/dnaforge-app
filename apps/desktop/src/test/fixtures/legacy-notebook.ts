export function legacyNotebookJson(
  id: string,
  title: string,
  content: unknown = { type: 'doc', content: [] }
): string {
  return JSON.stringify({ schema: 'waypoint.notebook.v1', kind: 'notebook', id, title, content });
}
