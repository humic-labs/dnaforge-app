import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { HTML_VIEWER_DOCUMENT_ORIGIN } from '../html-viewer-document-scheme';
import {
  buildHtmlViewerDocumentCsp,
  buildHtmlViewerOfflineInteractiveCsp,
  buildRendererCspHeader,
  isLocalUrl,
  isSafeExternalProtocol,
  isTrustedRendererUrl,
  SAFE_EXTERNAL_PROTOCOLS,
} from '../security';

describe('isTrustedRendererUrl', () => {
  it('allows paths on the exact configured dev origin', () => {
    expect(
      isTrustedRendererUrl(
        'http://127.0.0.1:3108/workspace?tab=1',
        'http://127.0.0.1:3108/?e2e=true'
      )
    ).toBe(true);
  });

  it.each([
    'http://127.0.0.1:3109/',
    'http://localhost:3108/',
    'https://127.0.0.1:3108/',
    'http://127.0.0.1:8000/health',
  ])('rejects a different loopback origin: %s', (candidate) => {
    expect(isTrustedRendererUrl(candidate, 'http://127.0.0.1:3108/')).toBe(false);
  });

  it('allows only the exact packaged renderer file', () => {
    const trusted = 'file:///Applications/DNAForge.app/Contents/Resources/app/renderer/index.html';
    expect(isTrustedRendererUrl(`${trusted}?e2e=true#home`, trusted)).toBe(true);
    expect(
      isTrustedRendererUrl(
        'file:///Applications/DNAForge.app/Contents/Resources/app/renderer/attacker.html',
        trusted
      )
    ).toBe(false);
  });
});

describe('isLocalUrl', () => {
  describe('allows local dev-server URLs', () => {
    it('allows http://localhost:1420/', () => {
      expect(isLocalUrl('http://localhost:1420/')).toBe(true);
    });

    it('allows http://localhost:3000/path', () => {
      expect(isLocalUrl('http://localhost:3000/path')).toBe(true);
    });

    it('allows https://localhost:443/', () => {
      expect(isLocalUrl('https://localhost:443/')).toBe(true);
    });

    it('allows http://127.0.0.1:8080/', () => {
      expect(isLocalUrl('http://127.0.0.1:8080/')).toBe(true);
    });

    it('allows http://[::1]:3000/', () => {
      expect(isLocalUrl('http://[::1]:3000/')).toBe(true);
    });

    it('allows http://localhost/ (no port)', () => {
      expect(isLocalUrl('http://localhost/')).toBe(true);
    });

    it('allows http://localhost:1420/deep/path?query=1#hash', () => {
      expect(isLocalUrl('http://localhost:1420/deep/path?query=1#hash')).toBe(true);
    });
  });

  describe('blocks remote / dangerous URLs', () => {
    it('blocks http://evil.com/', () => {
      expect(isLocalUrl('http://evil.com/')).toBe(false);
    });

    it('blocks http://localhost@evil.com/ (userinfo bypass)', () => {
      expect(isLocalUrl('http://localhost@evil.com/')).toBe(false);
    });

    it('blocks http://localhost:3000@evil.com/ (userinfo with port)', () => {
      expect(isLocalUrl('http://localhost:3000@evil.com/')).toBe(false);
    });

    it('blocks http://user:pass@localhost/ (username+password)', () => {
      expect(isLocalUrl('http://user:pass@localhost/')).toBe(false);
    });
  });

  describe('blocks non-http(s) schemes', () => {
    it('blocks javascript:alert(1)', () => {
      expect(isLocalUrl('javascript:alert(1)')).toBe(false);
    });

    it('blocks data:text/html,<h1>hi</h1>', () => {
      expect(isLocalUrl('data:text/html,<h1>hi</h1>')).toBe(false);
    });

    it('blocks file:///etc/passwd', () => {
      expect(isLocalUrl('file:///etc/passwd')).toBe(false);
    });

    it('blocks blob:http://evil.com/uuid', () => {
      expect(isLocalUrl('blob:http://evil.com/uuid')).toBe(false);
    });
  });

  describe('blocks edge cases', () => {
    it('blocks empty string', () => {
      expect(isLocalUrl('')).toBe(false);
    });

    it('blocks malformed URL', () => {
      expect(isLocalUrl('not-a-url')).toBe(false);
    });

    it('blocks http://localhost. (trailing dot — DNS resolves differently)', () => {
      expect(isLocalUrl('http://localhost./')).toBe(false);
    });
  });
});

describe('isSafeExternalProtocol', () => {
  describe('allows safe protocols', () => {
    it('allows http: URLs', () => {
      expect(isSafeExternalProtocol('http://example.com')).toBe(true);
    });

    it('allows https: URLs', () => {
      expect(isSafeExternalProtocol('https://example.com')).toBe(true);
    });

    it('allows mailto: URLs', () => {
      expect(isSafeExternalProtocol('mailto:user@example.com')).toBe(true);
    });
  });

  describe('blocks unsafe protocols', () => {
    it('blocks javascript: URLs', () => {
      expect(isSafeExternalProtocol('javascript:alert(1)')).toBe(false);
    });

    it('blocks file: URLs', () => {
      expect(isSafeExternalProtocol('file:///etc/passwd')).toBe(false);
    });

    it('blocks data: URLs', () => {
      expect(isSafeExternalProtocol('data:text/html,<h1>hi</h1>')).toBe(false);
    });

    it('blocks blob: URLs', () => {
      expect(isSafeExternalProtocol('blob:http://evil.com/uuid')).toBe(false);
    });
  });

  describe('handles invalid input', () => {
    it('returns false for malformed URLs', () => {
      expect(isSafeExternalProtocol('not-a-url')).toBe(false);
    });

    it('returns false for empty string', () => {
      expect(isSafeExternalProtocol('')).toBe(false);
    });
  });
});

describe('SAFE_EXTERNAL_PROTOCOLS', () => {
  it('contains exactly http:, https:, and mailto:', () => {
    expect(SAFE_EXTERNAL_PROTOCOLS).toEqual(new Set(['http:', 'https:', 'mailto:']));
  });

  it('does not contain ftp:', () => {
    expect(SAFE_EXTERNAL_PROTOCOLS.has('ftp:')).toBe(false);
  });
});

describe('renderer Content-Security-Policy', () => {
  const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');
  const metaPolicy = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1];

  it('enforces default-src, script-src, object-src, base-uri, and frame-ancestors in production', () => {
    const prod = buildRendererCspHeader({ isDev: false });
    expect(prod).toContain("default-src 'self'");
    expect(prod).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain("base-uri 'self'");
    expect(prod).toContain("frame-src 'self'");
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).not.toContain("'unsafe-eval'");
    const scriptDirective = prod
      .split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('script-src '));
    expect(scriptDirective).not.toContain("'unsafe-inline'");
  });

  it('allows Vite dev refresh scripts only in dev mode', () => {
    const dev = buildRendererCspHeader({ isDev: true });
    expect(dev).toContain("default-src 'self'");
    expect(dev).toContain("object-src 'none'");
    expect(dev).toContain("'unsafe-inline'");
  });

  it('declares a strict meta CSP in index.html for packaged file:// loads', () => {
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'self'");
    expect(html).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(html).toContain("object-src 'none'");
  });

  it.each([
    ['development header', buildRendererCspHeader({ isDev: true })],
    ['production header', buildRendererCspHeader({ isDev: false })],
    ['packaged HTML', metaPolicy ?? ''],
  ])('admits only the annotation artifact origin in the %s', (_surface, policy) => {
    const annotationSources = (policy.match(/\bconnect-src\s+([^;]+)/)?.[1] ?? '')
      .split(/\s+/)
      .filter((source) => source.startsWith('waypoint-annotation-scene:'));
    expect(annotationSources).toEqual(['waypoint-annotation-scene://artifact']);
  });

  it.each([
    ['development header', buildRendererCspHeader({ isDev: true })],
    ['production header', buildRendererCspHeader({ isDev: false })],
    ['packaged HTML', metaPolicy ?? ''],
  ])('frames only the app and the HTML viewer document origin in the %s', (_surface, policy) => {
    const frameSources = (policy.match(/\bframe-src\s+([^;]+)/)?.[1] ?? '').trim().split(/\s+/);
    expect(frameSources).toEqual(["'self'", HTML_VIEWER_DOCUMENT_ORIGIN]);
  });
});

describe('HTML viewer document Content-Security-Policy', () => {
  const directives = new Map(
    buildHtmlViewerDocumentCsp()
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .map(([name, ...sources]) => [name, sources])
  );

  it('allows inline page scripts', () => {
    expect(directives.get('script-src')).toContain("'unsafe-inline'");
  });

  it('keeps the document in an opaque-origin sandbox that cannot embed or submit', () => {
    expect(directives.get('sandbox')).toEqual(['allow-scripts']);
    expect(directives.get('default-src')).toEqual(["'none'"]);
    expect(directives.get('frame-src')).toEqual(["'none'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('form-action')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'none'"]);
  });

  it('gives page scripts no route to services on this computer', () => {
    expect(directives.get('connect-src')).toEqual(['https:', 'blob:', 'data:']);
    const sources = [...directives.values()].flat();
    expect(sources.filter((source) => /127\.0\.0\.1|localhost|\[::1\]/i.test(source))).toEqual([]);
    expect(sources.filter((source) => ['http:', 'ws:', '*'].includes(source))).toEqual([]);
  });
});

describe('HTML viewer offline interactive Content-Security-Policy', () => {
  const directives = new Map(
    buildHtmlViewerOfflineInteractiveCsp()
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .map(([name, ...sources]) => [name, sources])
  );

  it('blocks all network connections and prohibits every remote scheme across directives', () => {
    expect(directives.get('connect-src')).toEqual(["'none'"]);
    const sources = [...directives.values()].flat();
    expect(sources.filter((source) => /https?:|wss?:|\*/i.test(source))).toEqual([]);
    expect(sources.filter((source) => /127\.0\.0\.1|localhost|\[::1\]/i.test(source))).toEqual([]);
  });

  it('allows self-contained inline scripts and blob/data resources inside an opaque sandbox', () => {
    expect(directives.get('default-src')).toEqual(["'none'"]);
    expect(directives.get('script-src')).toEqual(["'unsafe-inline'", "'unsafe-eval'", 'blob:', 'data:']);
    expect(directives.get('style-src')).toEqual(["'unsafe-inline'", 'blob:', 'data:']);
    expect(directives.get('img-src')).toEqual(['data:', 'blob:']);
    expect(directives.get('font-src')).toEqual(['data:']);
    expect(directives.get('media-src')).toEqual(['data:', 'blob:']);
    expect(directives.get('worker-src')).toEqual(['blob:']);
    expect(directives.get('frame-src')).toEqual(["'none'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'none'"]);
    expect(directives.get('form-action')).toEqual(["'none'"]);
    expect(directives.get('sandbox')).toEqual(['allow-scripts']);
  });
});
