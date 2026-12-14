import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

interface ProtocolFailure {
  at: string;
  method: string;
  type: string;
  message: string;
}

interface ProtocolErrorInstance extends Error {
  method?: string;
  type?: string;
  setMessage(message: string): void;
}

export function observeProtocolFailures() {
  const require = createRequire(join(process.cwd(), 'package.json'));
  const packagePath = require.resolve('playwright-core/package.json');
  assert.equal(require(packagePath).version, '1.58.2');
  const { ProtocolError } = require(join(dirname(packagePath), 'lib/server/protocolError.js'));
  const prototype: ProtocolErrorInstance = ProtocolError.prototype;
  assert.equal(typeof prototype.setMessage, 'function');
  const original = prototype.setMessage;
  const failures: ProtocolFailure[] = [];
  let dropped = 0;
  function observed(this: ProtocolErrorInstance, message: string): void {
    if (failures.length < 200) {
      failures.push({
        at: new Date().toISOString(),
        method: typeof this.method === 'string' ? this.method.slice(0, 128) : 'unknown',
        type: typeof this.type === 'string' ? this.type.slice(0, 32) : 'unknown',
        message: typeof message === 'string' ? message.slice(0, 2048) : '<non-string message>',
      });
    } else {
      dropped += 1;
    }
    original.call(this, message);
  }
  prototype.setMessage = observed;
  return {
    finish() {
      assert.equal(prototype.setMessage, observed);
      prototype.setMessage = original;
      return { schema: 'dnaforge.electron-protocol-failures/v1', failures, dropped };
    },
  };
}
