/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import type { Terminal } from '@xterm/xterm';
import { WebLinkProvider } from '@xterm/addon-web-links/src/WebLinkProvider';

const strictUrlRegex =
  /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/;

export function createTerminalWebLinkProvider(
  terminal: Terminal,
  open: (event: MouseEvent, uri: string) => void
) {
  return new WebLinkProvider(terminal, strictUrlRegex, open, {});
}
