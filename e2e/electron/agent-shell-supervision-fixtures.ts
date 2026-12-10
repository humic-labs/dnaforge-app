import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ELECTRON_E2E_API_PORT, expect } from './electron-fixtures';

const TEST_API_PORT = Number(ELECTRON_E2E_API_PORT);
const HEALTH_URL = `http://127.0.0.1:${TEST_API_PORT}/health`;
export const SHELL_SENTINEL = 'E2E2228_DEFAULT_SHELL_READ_OK';
export const QUEUE_ONE_SENTINEL = 'E2E2228_QUEUE_ONE_DONE';
const QUEUE_TWO_SENTINEL = 'E2E2228_QUEUE_TWO_DONE';

export function createShellReadingCodexCli(): {
  rootDir: string;
  codexHome: string;
  executablePath: string;
  commandRecordPath: string;
  queueBlockRecordPath: string;
  emptyQueueBlockRecordPath: string;
  debugLogPath: string;
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'e2e2228-codex-cli-'));
  const executablePath = join(rootDir, 'codex');
  const codexHome = join(rootDir, 'codex-home');
  const sessionDir = join(codexHome, 'sessions');
  mkdirSync(sessionDir, { recursive: true });
  const commandRecordPath = join(sessionDir, 'shell-command.json');
  const queueBlockRecordPath = join(sessionDir, 'queue-block-started.json');
  const emptyQueueBlockRecordPath = join(sessionDir, 'empty-queue-block-started.json');
  const debugLogPath = join(sessionDir, 'fake-codex.log');
  writeFileSync(
    executablePath,
    `#!/usr/bin/env node
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const recordPath = ${JSON.stringify(commandRecordPath)};
const queueBlockRecordPath = ${JSON.stringify(queueBlockRecordPath)};
const emptyQueueBlockRecordPath = ${JSON.stringify(emptyQueueBlockRecordPath)};
const debugLogPath = ${JSON.stringify(debugLogPath)};
const debug = (message) => {
  try {
    fs.appendFileSync(debugLogPath, new Date().toISOString() + ' ' + process.pid + ' ' + message + '\\n');
  } catch {}
};
debug('argv ' + JSON.stringify(args));

if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.0.0-e2e2228\\n');
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  process.stdout.write('Logged in with ChatGPT\\n');
  process.exit(0);
}
if (args[0] === 'app-server' && args[1] === 'generate-json-schema') {
  const outFlag = args.indexOf('--out');
  const outDir = outFlag >= 0 ? args[outFlag + 1] : null;
  if (!outDir) process.exit(2);
  fs.mkdirSync(outDir, { recursive: true });
  const schema = (methods) => ({
    oneOf: methods.map((method) => ({ properties: { method: { const: method } } })),
  });
  fs.writeFileSync(
    require('node:path').join(outDir, 'ClientRequest.json'),
    JSON.stringify(schema([
      'initialize', 'thread/start', 'thread/resume', 'turn/start', 'turn/interrupt',
      'model/list', 'skills/list', 'plugin/list', 'thread/list', 'account/read',
      'mcpServerStatus/list'
    ]))
  );
  fs.writeFileSync(
    require('node:path').join(outDir, 'ServerRequest.json'),
    JSON.stringify(schema([
      'item/tool/requestUserInput', 'mcpServer/elicitation/request',
      'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
      'item/permissions/requestApproval'
    ]))
  );
  fs.writeFileSync(
    require('node:path').join(outDir, 'ServerNotification.json'),
    JSON.stringify(schema([
      'turn/started', 'item/started', 'item/completed', 'item/agentMessage/delta',
      'turn/completed', 'error'
    ]))
  );
  process.exit(0);
}
if (args.includes('mcp') && args.includes('list')) {
  process.stdout.write('[]\\n');
  process.exit(0);
}
if (args.includes('app-server')) {
  const readline = require('node:readline');
  let activeTurnId = null;
  let activePrompt = '';
  let turnCounter = 0;
  let mcpToolNames = null;
  let companionStarted = false;
  const listCompanionTools = (config) => {
    const server = config && config.mcp_servers && config.mcp_servers.dnaforge;
    if (!server || companionStarted) return;
    companionStarted = true;
    debug('companion spawn ' + JSON.stringify({ command: server.command, args: server.args }));
    const companion = spawn(server.command, server.args || [], {
      env: { ...process.env, ...(server.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    companion.stderr.on('data', (chunk) => debug('companion stderr ' + String(chunk).slice(0, 400)));
    companion.on('exit', (code, signal) => debug('companion exit ' + code + ' ' + signal));
    let buffer = '';
    const write = (message) => companion.stdin.write(JSON.stringify(message) + '\\n');
    companion.on('error', (error) => debug('companion error ' + error.message));
    companion.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      let newline = buffer.indexOf('\\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\\n');
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          debug('companion non-json ' + line.slice(0, 200));
          continue;
        }
        if (message.id === 1) {
          write({ jsonrpc: '2.0', method: 'notifications/initialized' });
          write({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (message.id === 2) {
          mcpToolNames = ((message.result && message.result.tools) || []).map((tool) => tool.name);
          debug('companion tools ' + mcpToolNames.length + (message.error ? ' error ' + JSON.stringify(message.error) : ''));
          companion.stdin.end();
          companion.kill('SIGTERM');
        }
      }
    });
    write({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {
        protocolVersion: '2025-11-25', capabilities: {},
        clientInfo: { name: 'dnaforge-e2e2228-app-server', version: '1' }
      }
    });
  };
  const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
  const respond = (id, result) => {
    if (typeof id === 'number') send({ id, result });
  };
  const complete = (turnId, item) => {
    send({ method: 'item/completed', params: { item } });
    send({ method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } });
    activeTurnId = null;
    activePrompt = '';
  };
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const frame = JSON.parse(line);
    const method = frame.method;
    debug('request ' + method + ' ' + (frame.id ?? ''));
    const params = frame.params || {};
    if (method === 'initialize') {
      respond(frame.id, {
        codexHome:
          process.env.CODEX_HOME ||
          require('node:path').join(require('node:os').homedir(), '.codex'),
      });
      return;
    }
    if (method === 'model/list') {
      respond(frame.id, {
        data: [{
          id: 'gpt-5.5', displayName: 'GPT-5.5', isDefault: true,
          supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
          defaultReasoningEffort: 'high', supportsPersonality: false
        }],
        nextCursor: null
      });
      return;
    }
    if (method === 'skills/list') {
      respond(frame.id, { data: [] });
      return;
    }
    if (method === 'plugin/list') {
      respond(frame.id, { marketplaces: [] });
      return;
    }
    if (method === 'thread/list') {
      respond(frame.id, { data: [] });
      return;
    }
    if (method === 'account/read') {
      respond(frame.id, { account: { id: 'e2e2228-test-account' } });
      return;
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      listCompanionTools(params.config);
      respond(frame.id, { thread: { id: params.threadId || 'e2e2228-app-server-thread' } });
      return;
    }
    if (method === 'mcpServerStatus/list') {
      respond(frame.id, {
        data: mcpToolNames
          ? [{
              name: 'dnaforge',
              tools: Object.fromEntries(mcpToolNames.map((name) => [name, { name }])),
              resources: [],
              resourceTemplates: []
            }]
          : [],
        nextCursor: null
      });
      return;
    }
    if (method === 'turn/start') {
      activePrompt = Array.isArray(params.input) && typeof params.input[0]?.text === 'string'
        ? params.input[0].text
        : '';
      activeTurnId = 'e2e2228-turn-' + (++turnCounter);
      respond(frame.id, { turn: { id: activeTurnId } });
      send({ method: 'turn/started', params: { turn: { id: activeTurnId, status: 'inProgress' } } });

      const queueAnswer = activePrompt.includes('[QUEUE_TWO]')
        ? { text: ${JSON.stringify(QUEUE_TWO_SENTINEL)}, suffix: 'two' }
        : activePrompt.includes('[QUEUE_ONE]')
          ? { text: ${JSON.stringify(QUEUE_ONE_SENTINEL)}, suffix: 'one' }
          : null;
      const isQueueBlock = activePrompt.includes('[QUEUE_BLOCK]');
      const isEmptyQueueBlock = activePrompt.includes('[EMPTY_QUEUE_BLOCK]');
      if (!queueAnswer && (isQueueBlock || isEmptyQueueBlock)) {
        if (companionStarted) {
          fs.writeFileSync(
            isEmptyQueueBlock ? emptyQueueBlockRecordPath : queueBlockRecordPath,
            JSON.stringify({ prompt: activePrompt })
          );
        }
        send({
          method: 'item/started',
          params: { item: {
            id: 'e2e2228-blocking-reasoning', type: 'reasoning',
            text: 'Waiting for the user to pause this deterministic turn.'
          } }
        });
        return;
      }
      if (queueAnswer) {
        complete(activeTurnId, {
          id: 'e2e2228-queue-answer-' + queueAnswer.suffix,
          type: 'agentMessage', text: queueAnswer.text
        });
        return;
      }

      const fileMatch = activePrompt.match(/\\[SHELL_FILE:([^\\]]+)\\]/);
      if (!fileMatch) {
        complete(activeTurnId, {
          id: 'e2e2228-invalid-prompt', type: 'agentMessage',
          text: 'Prompt did not carry the shell fixture path.'
        });
        return;
      }
      const filePath = fileMatch[1];
      const authorityProbe = activePrompt.includes('[AUTHORITY_PROBE]');
      const output = execFileSync(authorityProbe ? process.execPath : '/bin/sh', authorityProbe ? [filePath] : ['-lc', 'cat -- "$1"', 'e2e2228', filePath], {
        encoding: 'utf8',
      });
      fs.writeFileSync(recordPath, JSON.stringify({ command: authorityProbe ? 'node' : 'cat', filePath, output }));
      send({
        method: 'item/completed',
        params: { item: {
          id: 'e2e2228-workspace-call', type: 'mcpToolCall', server: 'dnaforge',
          tool: 'get_workspace', status: 'completed', arguments: {}, result: { ok: true }
        } }
      });
      send({
        method: 'item/completed',
        params: { item: {
          id: 'e2e2228-shell-call', type: 'commandExecution', status: 'completed',
          command: (authorityProbe ? 'node -- ' : 'cat -- ') + filePath, aggregatedOutput: output, exitCode: 0
        } }
      });
      complete(activeTurnId, {
        id: 'e2e2228-answer', type: 'agentMessage', text: output.trim()
      });
      return;
    }
    if (method === 'turn/interrupt') {
      const interruptedTurnId = activeTurnId || params.turnId || 'e2e2228-turn';
      respond(frame.id, {});
      send({
        method: 'turn/completed',
        params: { turn: { id: interruptedTurnId, status: 'interrupted' } }
      });
      activeTurnId = null;
      activePrompt = '';
      return;
    }
    respond(frame.id, {});
  });
} else if (args[0] !== 'exec') {
  process.stderr.write('Unsupported deterministic codex command: ' + args.join(' ') + '\\n');
  process.exit(2);
} else {

function configValue(key) {
  const prefix = key + '=';
  const raw = args.find((arg) => arg.startsWith(prefix));
  if (!raw) throw new Error('Missing Codex config: ' + key);
  return JSON.parse(raw.slice(prefix.length));
}

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  // The later marker is checked first in case a resumed provider prompt carries
  // earlier conversation text. Each invocation still answers only the newly
  // promoted queued instruction.
  const queueAnswer = prompt.includes('[QUEUE_TWO]')
    ? { text: ${JSON.stringify(QUEUE_TWO_SENTINEL)}, suffix: 'two' }
    : prompt.includes('[QUEUE_ONE]')
      ? { text: ${JSON.stringify(QUEUE_ONE_SENTINEL)}, suffix: 'one' }
      : null;
  const isQueueBlock = prompt.includes('[QUEUE_BLOCK]');
  const isEmptyQueueBlock = prompt.includes('[EMPTY_QUEUE_BLOCK]');
  if (!queueAnswer && (isQueueBlock || isEmptyQueueBlock)) {
    const sdkParentPid = process.ppid;
    fs.writeFileSync(
      isEmptyQueueBlock ? emptyQueueBlockRecordPath : queueBlockRecordPath,
      JSON.stringify({ prompt })
    );
    process.stdout.write(JSON.stringify({
      type: 'thread.started', thread_id: 'e2e2228-queue-thread'
    }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'turn.started' }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'e2e2228-skills-budget-notice', type: 'error',
        message: 'Skill descriptions were shortened to fit the skills context budget. Codex can still see every skill, but some descriptions are shorter. Disable unused skills or plugins to leave more room for the rest.'
      }
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'item.started',
      item: {
        id: 'e2e2228-blocking-reasoning', type: 'reasoning',
        text: 'Waiting for the user to pause this deterministic turn.'
      }
    }) + '\\n');
    // A failed/aborted Electron fixture can disappear before main requests an
    // orderly provider stop. Do not leave this intentionally blocking fake
    // reparented to launchd: it exhausts later native test launches and turns a
    // single failure into a suite-wide cascade.
    setInterval(() => {
      if (process.ppid !== sdkParentPid) process.exit(0);
    }, 250);
    return;
  }

  const fileMatch = prompt.match(/\\[SHELL_FILE:([^\\]]+)\\]/);
  if (!queueAnswer && !fileMatch) throw new Error('Prompt did not carry the shell fixture path.');
  const filePath = fileMatch?.[1] ?? '';
  const mcpCommand = configValue('mcp_servers.dnaforge.command');
  const mcpArgs = configValue('mcp_servers.dnaforge.args');
  const mcpEnv = {};
  for (const arg of args) {
    const prefix = 'mcp_servers.dnaforge.env.';
    if (!arg.startsWith(prefix)) continue;
    const separator = arg.indexOf('=', prefix.length);
    mcpEnv[arg.slice(prefix.length, separator)] = JSON.parse(arg.slice(separator + 1));
  }

  const companion = spawn(mcpCommand, mcpArgs, {
    env: { ...process.env, ...mcpEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let settled = false;
  const fail = (message) => {
    if (settled) return;
    settled = true;
    try { companion.kill('SIGTERM'); } catch {}
    process.stderr.write(message + (stderr ? ' (companion stderr withheld)' : '') + '\\n');
    process.exitCode = 3;
  };
  const send = (message) => companion.stdin.write(JSON.stringify(message) + '\\n');
  companion.stderr.on('data', (chunk) => { stderr += String(chunk); });
  companion.on('error', (error) => fail('MCP companion failed: ' + error.message));
  companion.on('exit', (code) => {
    if (!settled) fail('MCP companion exited before get_workspace completed: ' + code);
  });
  companion.stdout.on('data', (chunk) => {
    stdout += String(chunk);
    let newline = stdout.indexOf('\\n');
    while (newline !== -1) {
      const line = stdout.slice(0, newline).trim();
      stdout = stdout.slice(newline + 1);
      newline = stdout.indexOf('\\n');
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id === 1) {
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
      } else if (message.id === 2) {
        const names = new Set((message.result?.tools ?? []).map((tool) => tool.name));
        if (!names.has('get_workspace')) return fail('get_workspace was not advertised.');
        process.stdout.write(JSON.stringify({
          type: 'thread.started', thread_id: 'e2e2228-deterministic-thread'
        }) + '\\n');
        process.stdout.write(JSON.stringify({ type: 'turn.started' }) + '\\n');
        process.stdout.write(JSON.stringify({
          type: 'item.started',
          item: {
            id: 'e2e2228-workspace-call', type: 'mcp_tool_call', server: 'dnaforge',
            tool: 'get_workspace', status: 'in_progress', arguments: {}
          }
        }) + '\\n');
        send({
          jsonrpc: '2.0', id: 3, method: 'tools/call',
          params: { name: 'get_workspace', arguments: {} }
        });
      } else if (message.id === 3) {
        if (message.error || message.result?.isError === true) {
          return fail('get_workspace did not complete successfully.');
        }
        if (queueAnswer) {
          const events = [
            {
              type: 'item.completed',
              item: {
                id: 'e2e2228-skills-budget-notice-' + queueAnswer.suffix,
                type: 'error',
                message: 'Skill descriptions were shortened to fit the skills context budget. Codex can still see every skill, but some descriptions are shorter. Disable unused skills or plugins to leave more room for the rest.'
              }
            },
            {
              type: 'item.completed',
              item: {
                id: 'e2e2228-workspace-call', type: 'mcp_tool_call', server: 'dnaforge',
                tool: 'get_workspace', status: 'completed', arguments: {}, result: message.result
              }
            },
            {
              type: 'item.completed',
              item: {
                id: 'e2e2228-queue-answer-' + queueAnswer.suffix,
                type: 'agent_message', text: queueAnswer.text
              }
            },
            {
              type: 'turn.completed',
              usage: {
                input_tokens: 1, cached_input_tokens: 0, output_tokens: 1,
                reasoning_output_tokens: 0
              }
            }
          ];
          for (const event of events) process.stdout.write(JSON.stringify(event) + '\\n');
          settled = true;
          companion.stdin.end();
          companion.kill('SIGTERM');
          return;
        }
        const authorityProbe = prompt.includes('[AUTHORITY_PROBE]');
        const output = execFileSync(authorityProbe ? process.execPath : '/bin/sh', authorityProbe ? [filePath] : ['-lc', 'cat -- "$1"', 'e2e2228', filePath], {
          encoding: 'utf8',
        });
        fs.writeFileSync(recordPath, JSON.stringify({ command: authorityProbe ? 'node' : 'cat', filePath, output }));
        const events = [
          {
            type: 'item.completed',
            item: {
              id: 'e2e2228-workspace-call', type: 'mcp_tool_call', server: 'dnaforge',
              tool: 'get_workspace', status: 'completed', arguments: {}, result: message.result
            }
          },
          {
            type: 'item.completed',
            item: {
              id: 'e2e2228-shell-call', type: 'command_execution', status: 'completed',
              command: (authorityProbe ? 'node -- ' : 'cat -- ') + filePath, aggregated_output: output, exit_code: 0
            }
          },
          {
            type: 'item.completed',
            item: { id: 'e2e2228-answer', type: 'agent_message', text: output.trim() }
          },
          {
            type: 'turn.completed',
            usage: {
              input_tokens: 1, cached_input_tokens: 0, output_tokens: 1,
              reasoning_output_tokens: 0
            }
          }
        ];
        for (const event of events) process.stdout.write(JSON.stringify(event) + '\\n');
        settled = true;
        companion.stdin.end();
        companion.kill('SIGTERM');
      }
    }
  });
  send({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'dnaforge-e2e2228-provider', version: '1' }
    }
  });
});
}
`
  );
  chmodSync(executablePath, 0o755);
  return {
    rootDir,
    codexHome,
    debugLogPath,
    executablePath,
    commandRecordPath,
    queueBlockRecordPath,
    emptyQueueBlockRecordPath,
  };
}

export async function waitForSidecar(): Promise<void> {
  await expect
    .poll(
      () =>
        fetch(HEALTH_URL)
          .then((response) => response.ok)
          .catch(() => false),
      { timeout: 60_000, message: `sidecar /health never came up at ${HEALTH_URL}` }
    )
    .toBe(true);
}
