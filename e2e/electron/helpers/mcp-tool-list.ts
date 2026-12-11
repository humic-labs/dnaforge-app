interface PagedToolLister<T> {
  listTools(params?: { cursor?: string }): Promise<{ tools: T[]; nextCursor?: string }>;
}

/** The app's MCP servers return tools/list in pages; read every page. */
export async function listAllTools<T>(client: PagedToolLister<T>): Promise<{ tools: T[] }> {
  const tools: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return { tools };
}
