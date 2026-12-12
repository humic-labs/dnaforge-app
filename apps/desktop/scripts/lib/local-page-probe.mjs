import { exit } from 'node:process';
import { requestRenderer } from '../dev-single-instance-guard.cjs';

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} failed with HTTP ${response.status}`);
  return response.json();
}

export async function findPageTarget(cdpUrl, acceptUrl = (url) => url.includes('localhost:')) {
  const targets = await fetchJson(`${cdpUrl.replace(/\/$/, '')}/json/list`);
  const page = targets.find(
    (target) =>
      target.type === 'page' && target.webSocketDebuggerUrl && acceptUrl(String(target.url ?? ''))
  );
  if (!page) throw new Error(`No Electron page target found at ${cdpUrl}/json/list`);
  return page;
}

export async function evaluatePageProbe(target, probe, argument, timeout = 30000) {
  const expression = `(${probe.toString()})(${JSON.stringify(argument) ?? ''})`;
  const reply = await requestRenderer(
    new URL(target.webSocketDebuggerUrl),
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true, timeout },
    timeout,
    'reject'
  );
  if (reply.error) throw new Error(reply.error.message ?? JSON.stringify(reply.error));
  const { result, exceptionDetails } = reply.result;
  if (exceptionDetails) throw new Error(exceptionDetails.text ?? 'Runtime.evaluate failed');
  if (result.type !== 'string') throw new Error(`Unexpected probe result type: ${result.type}`);
  return JSON.parse(result.value);
}

export async function runLocalPageProbe({ defaultUrl, command, filename, probe, argument }) {
  const fallbackUrl = 'http://127.0.0.1:9230';
  let cdpUrl = defaultUrl ?? fallbackUrl;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === '--cdp') {
      cdpUrl = process.argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage:
  pnpm --dir apps/desktop run ${command}
  node apps/desktop/scripts/${filename} [--cdp ${fallbackUrl}]
`);
      exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const page = await findPageTarget(cdpUrl);
  const result = await evaluatePageProbe(page, probe, argument?.());
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) exit(1);
}
