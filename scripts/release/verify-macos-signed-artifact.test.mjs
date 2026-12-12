import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { runStaplerValidate } from './verify-macos-signed-artifact.mjs';

const DROPPED =
  'xcrun stapler failed (68): Error Domain=NSURLErrorDomain Code=-1005 "The network connection was lost." The validate action failed! Error 68.';

describe('runStaplerValidate', () => {
  it('retries a dropped connection to Apple, then succeeds', () => {
    const calls = [];
    const sleeps = [];
    const output = runStaplerValidate('/tmp/a.dmg', {
      delayMs: 10,
      sleep: (ms) => sleeps.push(ms),
      runCommand: (command, args) => {
        calls.push([command, ...args]);
        if (calls.length < 3) throw new Error(DROPPED);
        return 'The validate action worked!';
      },
    });
    assert.equal(output, 'The validate action worked!');
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0], ['/usr/bin/xcrun', 'stapler', 'validate', '/tmp/a.dmg']);
    assert.deepEqual(sleeps, [10, 20]);
  });

  it('does not retry a missing ticket', () => {
    let calls = 0;
    assert.throws(
      () => runStaplerValidate('/tmp/a.dmg', {
        sleep: () => assert.fail('must not wait'),
        runCommand: () => { calls += 1; throw new Error('xcrun stapler failed (65): does not have a ticket stapled to it'); },
      }),
      /does not have a ticket/
    );
    assert.equal(calls, 1);
  });

  it('gives up after the last attempt', () => {
    let calls = 0;
    assert.throws(
      () => runStaplerValidate('/tmp/a.dmg', {
        attempts: 3,
        sleep: () => {},
        runCommand: () => { calls += 1; throw new Error(DROPPED); },
      }),
      /network connection was lost/
    );
    assert.equal(calls, 3);
  });
});
