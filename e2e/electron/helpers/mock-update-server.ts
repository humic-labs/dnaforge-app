import { createHash } from 'crypto';
import { createServer, type Server } from 'http';
import { AddressInfo } from 'net';

export interface MockUpdateServer {
  url: string;
  requests: string[];
  stop: () => Promise<void>;
}

export function stripUpdateRequestQuery(rawUrl: string): string {
  return rawUrl.split('?')[0];
}

export function expectedFeedManifestPath(arch: string, manifest = 'latest-mac.yml'): string {
  return `/humic/updates/stable/${arch}/${manifest}`;
}

export async function startMockUpdateServer(opts: {
  version: string;
  arch?: 'arm64' | 'x64';
  port?: number;
  offerUpdate?: () => boolean;
}): Promise<MockUpdateServer> {
  const arch = opts.arch ?? 'arm64';
  const requests: string[] = [];

  const emptyHash = createHash('sha512').update('').digest('base64');
  const isoDate = new Date().toISOString();

  const assets = {
    macDmg: `DNAForge-${opts.version}-${arch}.dmg`,
    macZip: `DNAForge-${opts.version}-${arch}-mac.zip`,
    linuxAppImage: `DNAForge-${opts.version}.AppImage`,
    winExe: `DNAForge-${opts.version}.exe`,
    winNupkg: `DNAForge-${opts.version}-full.nupkg`,
  };

  const manifests = {
    '/latest-mac.yml': [
      `version: ${opts.version}`,
      `files:`,
      `  - url: ${assets.macDmg}`,
      `    sha512: ${emptyHash}`,
      `    size: 0`,
      `  - url: ${assets.macZip}`,
      `    sha512: ${emptyHash}`,
      `    size: 0`,
      `path: ${assets.macDmg}`,
      `sha512: ${emptyHash}`,
      `releaseDate: '${isoDate}'`,
      '',
    ].join('\n'),
    '/latest-linux.yml': [
      `version: ${opts.version}`,
      `files:`,
      `  - url: ${assets.linuxAppImage}`,
      `    sha512: ${emptyHash}`,
      `    size: 0`,
      `path: ${assets.linuxAppImage}`,
      `sha512: ${emptyHash}`,
      `releaseDate: '${isoDate}'`,
      '',
    ].join('\n'),
    '/latest.yml': [
      `version: ${opts.version}`,
      `files:`,
      `  - url: ${assets.winExe}`,
      `    sha512: ${emptyHash}`,
      `    size: 0`,
      `  - url: ${assets.winNupkg}`,
      `    sha512: ${emptyHash}`,
      `    size: 0`,
      `path: ${assets.winExe}`,
      `sha512: ${emptyHash}`,
      `releaseDate: '${isoDate}'`,
      '',
    ].join('\n'),
  };

  const server: Server = createServer((req, res) => {
    if (!req.url) {
      res.writeHead(404);
      res.end();
      return;
    }
    const path = stripUpdateRequestQuery(req.url);
    requests.push(path);

    const manifest = Object.entries(manifests).find(([suffix]) => path.endsWith(suffix));
    if (manifest) {
      const body = manifest[1];
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      res.end(
        opts.offerUpdate?.() === false ? body.replace(/^version: [^\n]+/, 'version: 0.0.0') : body
      );
      return;
    }

    const knownAssets = Object.values(assets);
    if (knownAssets.some((name) => path.endsWith(name))) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end('');
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && opts.port) {
        reject(
          new Error(
            `mock update server: port ${opts.port} is already in use — a stale mock ` +
              `or another process holds it. Free it (e.g. \`lsof -ti :${opts.port} | xargs kill\`) and retry.`
          )
        );
        return;
      }
      reject(err);
    };
    server.once('error', onError);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  const port = addr?.port ?? 0;

  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
