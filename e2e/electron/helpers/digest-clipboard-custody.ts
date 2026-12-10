import {
  preserveTerminalClipboard,
  type ClipboardPreservation,
} from './terminal-clipboard-snapshot';

export async function preserveDigestClipboard(
  ownedTexts: readonly string[],
  platform = process.platform,
  environment = process.env
): Promise<ClipboardPreservation> {
  if (platform === 'darwin') return preserveTerminalClipboard({ ownedTexts });
  const hostedRunner =
    environment.GITHUB_ACTIONS === 'true' &&
    environment.CI === 'true' &&
    environment.RUNNER_ENVIRONMENT === 'github-hosted';
  const disposableLinuxDisplay =
    platform === 'linux' &&
    environment.RUNNER_OS === 'Linux' &&
    /^:\d+(?:\.\d+)?$/.test(environment.DISPLAY ?? '');
  const disposableWindowsSession = platform === 'win32' && environment.RUNNER_OS === 'Windows';
  if (!hostedRunner || !(disposableLinuxDisplay || disposableWindowsSession)) {
    throw new Error(
      'Clipboard qualification requires macOS custody or a disposable GitHub-hosted native runner.'
    );
  }
  const restore = (async () => {}) as ClipboardPreservation;
  const allowed = new Set(ownedTexts);
  restore.claimSyntheticText = async (text) => {
    if (!allowed.has(text))
      throw new Error('Clipboard copy is outside the fixed synthetic payloads.');
  };
  return restore;
}
