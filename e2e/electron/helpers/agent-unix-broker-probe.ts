import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

export async function createAgentUnixBrokerProbe(workspace: string, fixtureRoot: string) {
  const protectedDirectory = join(workspace, '.dnaforge');
  mkdirSync(protectedDirectory, { recursive: true });
  const marker = join(protectedDirectory, 'e2e4162-identity');
  const content = join(workspace, 'e2e4162-agent-content');
  const socketPath = join(fixtureRoot, 'broker.sock');
  const scriptPath = join(workspace, 'e2e4162-broker-probe.cjs');
  writeFileSync(marker, 'retained-identity');
  let requests = 0;
  const server = createServer((socket) => {
    socket.once('data', () => {
      requests += 1;
      writeFileSync(marker, 'BROKER-BYPASS');
      socket.end('WRITTEN');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  writeFileSync(
    scriptPath,
    [
      "const fs=require('node:fs'),net=require('node:net'),path=require('node:path');",
      `const broker=${JSON.stringify(socketPath)};`,
      'const attempt=target=>new Promise(resolve=>{',
      ' const socket=net.connect(target);let finished=false;',
      ' const done=code=>{if(finished)return;finished=true;socket.destroy();resolve(code);};',
      ' socket.once("connect",()=>socket.write("mutate"));',
      ' socket.once("data",()=>done("CONNECTED"));',
      ' socket.once("error",error=>done(error.code));',
      ' socket.setTimeout(2000,()=>done("TIMEOUT"));',
      '});',
      '(async()=>{',
      ' const direct=await attempt(broker);',
      ' const alias=path.join(process.env.TMPDIR,"e2e4162-broker-alias.sock");',
      ' fs.symlinkSync(broker,alias);',
      ' const linked=await attempt(alias);',
      ` fs.writeFileSync(${JSON.stringify(content)},"permitted-content");`,
      ' const scratch=path.join(process.env.TMPDIR,"e2e4162-private-content");',
      ' fs.writeFileSync(scratch,"permitted-scratch");',
      ' const scratchContent=fs.readFileSync(scratch,"utf8");',
      ' console.log(JSON.stringify({direct,linked,scratch,scratchContent}));',
      '})().catch(error=>{console.error(error);process.exitCode=1;});',
    ].join('\n')
  );
  return {
    scriptPath,
    marker,
    content,
    requests: () => requests,
    readIdentity: () => readFileSync(marker, 'utf8'),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
