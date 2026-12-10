export function applyExternalReplayPolicy(
  environment: NodeJS.ProcessEnv,
  defaultReplayDirectory: string,
  defaultReplayExists: boolean
): NodeJS.ProcessEnv {
  const result = { ...environment };
  const liveExternal =
    result.DNAFORGE_E2E_LIVE_EXTERNAL === '1' || result.COMPUTE_LIVE_EXECUTE === '1';
  if (liveExternal) {
    delete result.EXTERNAL_REPLAY_DIR;
    delete result.EXTERNAL_REPLAY_TRACE_FILE;
  } else if (!result.EXTERNAL_REPLAY_DIR && defaultReplayExists) {
    result.EXTERNAL_REPLAY_DIR = defaultReplayDirectory;
  }
  if (result.EXTERNAL_REPLAY_DIR && !result.WAYPOINT_ENVIRONMENT) {
    result.WAYPOINT_ENVIRONMENT = 'test';
  }
  if (result.EXTERNAL_REPLAY_DIR) {
    delete result.NCBI_API_KEY;
    delete result.NCBI_TOOL_EMAIL;
  }
  return result;
}
