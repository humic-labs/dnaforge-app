export type FixtureStartupMode =
  | 'workspace'
  | 'empty-e2e'
  | 'production-empty'
  | 'production-first-run';
export function fixtureStartupSelection(
  mode: FixtureStartupMode = 'workspace',
  workspacePath: string
): { workspaceArgs: string[]; testArgs: string[]; timeout: 30000 | 45000; waypointTest: boolean } {
  switch (mode) {
    case 'workspace':
      return {
        workspaceArgs: [`--workspace=${workspacePath}`],
        testArgs: ['--e2e'],
        timeout: 30000,
        waypointTest: true,
      };
    case 'empty-e2e':
      return { workspaceArgs: [], testArgs: ['--e2e'], timeout: 30000, waypointTest: true };
    case 'production-empty':
      return { workspaceArgs: [], testArgs: [], timeout: 45000, waypointTest: true };
    case 'production-first-run':
      return { workspaceArgs: [], testArgs: [], timeout: 45000, waypointTest: false };
    default:
      throw new Error('Unsupported fixed Electron fixture startup mode');
  }
}
