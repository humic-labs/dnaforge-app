import { createServer } from 'node:net';
import { execFile } from 'node:child_process';

export function reserveLoopbackPort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('The loopback listener has no port.')));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

export function processLoopbackListenerUrls(pid: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      'lsof',
      ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
      { timeout: 5_000, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error && ((error as Error & { code?: string | number }).code !== 1 || stderr.trim())) {
          reject(error);
          return;
        }
        resolve(
          [
            ...new Set(
              stdout.split(/\r?\n/u).flatMap((line) => {
                const port = /^n127\.0\.0\.1:(\d+)$/u.exec(line)?.[1];
                return port ? [`http://127.0.0.1:${port}/`] : [];
              })
            ),
          ].sort()
        );
      }
    );
  });
}

export function sshForwardUrl(invocation: string): string {
  const port = invocation.match(/(?:^| )-L 127\.0\.0\.1:(\d+):127\.0\.0\.1:\d+(?: |$)/u)?.[1];
  if (!port) throw new Error('The SSH invocation has no managed loopback forward.');
  return `http://127.0.0.1:${port}/`;
}

export function loopbackPortIsReleased(url: string): Promise<boolean> {
  const port = Number(new URL(url).port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535)
    throw new Error('Invalid loopback port.');
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () =>
      server.close(() => resolve(true))
    );
  });
}
