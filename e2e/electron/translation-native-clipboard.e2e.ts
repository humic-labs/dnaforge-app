// @electron-lane linux
import { test, translationClipboardCase } from './translation-native-clipboard-suite';

test.use({ sidecarOwnership: 'electron' });

test('Copy Translation delivers the selected frame to the native clipboard', translationClipboardCase);
