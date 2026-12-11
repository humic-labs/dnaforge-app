// @electron-lane macos-gpu
import { test, translationClipboardCase } from './translation-native-clipboard-suite';

test.beforeAll(() => {
  if (
    process.platform !== 'darwin' ||
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.CI !== 'true' ||
    process.env.RUNNER_OS !== 'macOS' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  ) {
    throw new Error(
      'Native translation clipboard proof requires a disposable GitHub-hosted macOS runner.'
    );
  }
});

test.use({ sidecarOwnership: 'electron' });

test('Copy Translation delivers the selected frame to the native clipboard', translationClipboardCase);
