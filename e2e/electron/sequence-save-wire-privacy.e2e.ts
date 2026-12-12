// @electron-lane macos-gpu
import { test } from './helpers/native-workflow-telemetry';
import { registerSequenceSaveWirePrivacyTests } from './sequence-save-wire-privacy-suite';

registerSequenceSaveWirePrivacyTests((title, body) => test(title, body));
