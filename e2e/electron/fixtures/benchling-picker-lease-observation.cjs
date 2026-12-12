const { Session } = require('node:inspector/promises');
const { dirname, join, sep } = require('node:path');
const { pathToFileURL } = require('node:url');

let active;

async function start(mainFile, userDataDir) {
  const session = new Session();
  const scripts = [];
  const prefix = pathToFileURL(dirname(mainFile) + sep).href;
  session.connect();
  session.on('Debugger.scriptParsed', ({ params }) => {
    if (params.url.startsWith(prefix)) scripts.push(params);
  });
  const held = new Map();
  const queued = new WeakMap();
  const nextOwner = new Map();
  const surveys = [];
  const ownedRoot = join(userDataDir, 'managed-workspaces') + sep;
  globalThis.__benchlingPickerLeaseObserver = {
    acquired(release, root, mode, stack) {
      if (!root.startsWith(ownedRoot)) return;
      held.set(release, { root, mode, stack: nextOwner.get(root) ?? stack });
      nextOwner.delete(root);
    },
    released(release) {
      held.delete(release);
    },
    queued(waiter, stack) {
      queued.set(waiter, stack);
    },
    granting(root, waiter) {
      if (root.startsWith(ownedRoot)) nextOwner.set(root, queued.get(waiter));
    },
    survey(root, state, stack) {
      if (!root.startsWith(ownedRoot) || !stack.includes('inspectWorkspace')) return;
      surveys.push({
        root,
        at: Date.now(),
        readers: state?.readers ?? 0,
        writer: state?.writer ?? false,
        holders: [...held.values()].filter((entry) => entry.root === root),
        waiters: (state?.waiters ?? []).map((w) => ({ mode: w.mode, stack: queued.get(w) })),
      });
    },
  };
  try {
    await session.post('Debugger.enable');
    for (const { scriptId, url } of scripts) {
      const { scriptSource } = await session.post('Debugger.getScriptSource', { scriptId });
      if (!scriptSource.includes('function tryAcquireWorkspaceMutationShared(')) continue;
      const lines = scriptSource.split('\n');
      const probes = [
        ['heldMutationLeases.set(release, root)', 'acquired(release,root,mode,new Error().stack)'],
        ['heldMutationLeases.delete(release);', 'released(release)'],
        ['state.waiters.push(waiter);', 'queued(waiter,new Error().stack)'],
        ['if (first.signal && first.abortListener)', 'granting(root,first)'],
        [
          'if (state && (state.readers > 0 || state.writer || state.waiters.length > 0))',
          'survey(root,state,new Error().stack)',
        ],
      ];
      for (const [marker, observe] of probes) {
        const matching = lines.flatMap((line, i) => (line.includes(marker) ? [i] : []));
        if (matching.length !== 1) throw new Error('Ambiguous lease observation point: ' + marker);
        const lineNumber = matching[0];
        const result = await session.post('Debugger.setBreakpoint', {
          location: { scriptId, lineNumber, columnNumber: lines[lineNumber].search(/\S/) },
          condition: '(globalThis.__benchlingPickerLeaseObserver.' + observe + ', false)',
        });
        if (result.actualLocation.lineNumber !== lineNumber)
          throw new Error('Lease observation moved: ' + marker);
      }
      active = { session, surveys, url };
      return;
    }
    throw new Error('The selected build did not load the workspace lease module');
  } catch (error) {
    session.disconnect();
    delete globalThis.__benchlingPickerLeaseObserver;
    throw error;
  }
}

function finish() {
  if (!active) throw new Error('Lease observation was not started');
  const { session, url, surveys } = active;
  session.disconnect();
  delete globalThis.__benchlingPickerLeaseObserver;
  active = undefined;
  return { module: url, surveys };
}

module.exports = { start, finish };
