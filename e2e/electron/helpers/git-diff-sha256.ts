import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

export async function gitDiffSha256(repo: string): Promise<string> {
  const diff = spawn('git', ['-C', repo, 'diff', '--binary', 'HEAD'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const hash = createHash('sha256');
  let stderr = '';
  diff.stdout.on('data', (chunk: Buffer) => hash.update(chunk));
  diff.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    diff.once('error', reject);
    diff.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Source diff failed: ${code ?? signal}: ${stderr}`));
    });
  });
  return hash.digest('hex');
}
