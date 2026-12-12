#!/usr/bin/env node

import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const APPROVED_UPSTREAM_ORIGINS = new Set(['https://us.i.posthog.com', 'https://eu.i.posthog.com']);
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const SDK_ASSETS = new Set([
  'posthog-recorder.js',
  'lazy-recorder.js',
  'recorder.js',
  'exception-autocapture.js',
  'dead-clicks-autocapture.js',
]);
const ASSET_ORIGINS = new Map([
  ['https://us.i.posthog.com', 'https://us-assets.i.posthog.com'],
  ['https://eu.i.posthog.com', 'https://eu-assets.i.posthog.com'],
]);
const CANARY_TOKEN_HEADER = 'x-dnaforge-canary-token';
const APPROVED_CLIENT_ORIGINS = new Set(['file://', 'null']);
const APPROVED_REQUEST_PATHS = new Set(['/batch/', '/e/', '/i/v0/e/']);
const APPROVED_PREFLIGHT_HEADERS = new Set(['content-type', CANARY_TOKEN_HEADER]);
const REQUEST_HEADERS_TO_FORWARD = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'access-control-request-headers',
  'access-control-request-method',
  'content-encoding',
  'content-type',
  'user-agent',
]);
const RESPONSE_HEADERS_TO_DROP = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
]);

export async function startPostHogCanaryProxy({
  upstreamHost,
  port = 0,
  allowLoopbackUpstreamForTest = false,
  sdk,
  fetchImpl = globalThis.fetch,
  onForward,
} = {}) {
  const upstream = validateUpstream(upstreamHost, allowLoopbackUpstreamForTest);
  const projectApiKey = validateSdk(sdk);
  if (typeof fetchImpl !== 'function') throw new Error('Canary transport is unavailable');
  if (onForward !== undefined && typeof onForward !== 'function')
    throw new Error('Canary forward observer must be a function');
  const assetOrigin = ASSET_ORIGINS.get(upstream.origin) ?? upstream.origin;
  const token = randomBytes(32).toString('hex');
  const sockets = new Set();
  let closePromise;
  const server = http.createServer(async (request, response) => {
    try {
      const requestOrigin = firstHeader(request.headers.origin);
      if (requestOrigin && !APPROVED_CLIENT_ORIGINS.has(requestOrigin)) {
        response.writeHead(403, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'origin_not_allowed' }));
        return;
      }
      const method = request.method ?? '';
      if (method !== 'POST' && method !== 'OPTIONS' && !(projectApiKey && method === 'GET')) {
        response.writeHead(405, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
      }
      const rawPath = (request.url ?? '/').split('?')[0];
      if (
        !rawPath.startsWith('/') ||
        rawPath.startsWith('//') ||
        /[%\\]/.test(rawPath) ||
        rawPath.split('/').some((part) => part === '.' || part === '..')
      ) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'path_not_allowed' }));
        return;
      }
      const incomingUrl = new URL(request.url ?? '/', 'http://canary.invalid');
      const route = resolveRoute(incomingUrl, projectApiKey);
      if (!route) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'path_not_allowed' }));
        return;
      }
      if (method === 'OPTIONS') {
        if (!isApprovedPreflight(request, route.method)) {
          response.writeHead(403, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'preflight_not_allowed' }));
          return;
        }
        const headers = {
          'access-control-allow-headers': `content-type, ${CANARY_TOKEN_HEADER}`,
          'access-control-allow-methods': `${route.method}, OPTIONS`,
          'access-control-max-age': '600',
        };
        if (requestOrigin) {
          headers['access-control-allow-origin'] = requestOrigin;
          headers.vary = 'Origin';
        }
        response.writeHead(204, headers);
        response.end();
        return;
      }
      if (method !== route.method) {
        response.writeHead(405, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
      }
      if (!route.publicRead && !hasValidCanaryToken(request, token)) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'canary_token_required' }));
        return;
      }
      const body = await readBoundedBody(request);
      if (method === 'GET' && body.length) throw new Error('SDK GET cannot carry a body');
      const target = new URL(
        `${incomingUrl.pathname}${incomingUrl.search}`,
        route.assets ? assetOrigin : upstream
      );
      const upstreamResponse = await fetchImpl(target, {
        method,
        headers: forwardRequestHeaders(request.headers),
        ...(method === 'POST' ? { body } : {}),
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      if (upstreamResponse.status >= 300 && upstreamResponse.status < 400)
        throw new Error('Upstream redirects are refused');
      const responseBody = await readBoundedResponse(upstreamResponse);
      if (route.ingest && upstreamResponse.ok)
        onForward?.({
          path: incomingUrl.pathname,
          search: incomingUrl.search,
          headers: {
            'content-type': firstHeader(request.headers['content-type']) ?? '',
            'content-encoding': firstHeader(request.headers['content-encoding']) ?? '',
          },
          body,
        });
      const responseHeaders = forwardResponseHeaders(upstreamResponse.headers);
      if (requestOrigin) {
        responseHeaders['access-control-allow-origin'] = requestOrigin;
        responseHeaders.vary = appendVary(responseHeaders.vary, 'Origin');
      }
      response.writeHead(upstreamResponse.status, responseHeaders);
      response.end(responseBody);
    } catch (error) {
      const status = error instanceof RequestTooLargeError ? 413 : 502;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ error: status === 413 ? 'request_too_large' : 'upstream_failed' })
      );
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await closeServer(server);
    throw new Error('PostHog canary proxy failed to bind a TCP port');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    close: () => {
      closePromise ??= closeServer(server, sockets);
      return closePromise;
    },
  };
}

function validateSdk(sdk) {
  if (sdk === undefined) return undefined;
  if (
    !sdk ||
    typeof sdk !== 'object' ||
    Array.isArray(sdk) ||
    Object.keys(sdk).length !== 1 ||
    !Object.hasOwn(sdk, 'projectApiKey') ||
    typeof sdk.projectApiKey !== 'string' ||
    !/^phc_[A-Za-z0-9_-]{4,256}$/.test(sdk.projectApiKey)
  )
    throw new Error('Invalid SDK project authority');
  return sdk.projectApiKey;
}

function resolveRoute(url, projectApiKey) {
  if (APPROVED_REQUEST_PATHS.has(url.pathname))
    return { method: 'POST', publicRead: false, assets: false, ingest: true };
  if (!projectApiKey) return null;
  const digits = (value) => /^\d{1,20}$/.test(value);
  const version = (value) => /^[A-Za-z0-9._-]{1,64}$/.test(value);
  const common = {
    _: digits,
    ver: version,
    ip: (value) => value === '0',
    compression: (value) => value === 'base64' || value === 'gzip-js',
  };
  let route, rules;
  if (
    url.pathname === `/array/${projectApiKey}/config` ||
    url.pathname === `/array/${projectApiKey}/config.js`
  ) {
    route = { method: 'GET', publicRead: true, assets: true };
    rules = common;
  } else if (
    url.pathname.startsWith('/static/') &&
    SDK_ASSETS.has(url.pathname.slice('/static/'.length))
  ) {
    route = { method: 'GET', publicRead: true, assets: true };
    rules = { v: version };
  } else if (url.pathname === '/flags' || url.pathname === '/flags/') {
    route = { method: 'POST', publicRead: false, assets: false };
    rules = {
      ...common,
      v: (value) => value === '2',
      only_evaluate_survey_feature_flags: (value) => value === 'true',
    };
  } else if (url.pathname === '/s' || url.pathname === '/s/') {
    route = { method: 'POST', publicRead: false, assets: false };
    rules = common;
  } else if (
    url.pathname === '/api/web_experiments/' &&
    url.searchParams.get('token') === projectApiKey
  ) {
    route = { method: 'GET', publicRead: true, assets: false };
    rules = {
      token: (value) => value === projectApiKey,
      _: digits,
      ver: version,
      ip: (value) => value === '0',
    };
  } else return null;
  const seen = new Set();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || !Object.hasOwn(rules, key) || !rules[key](value)) return null;
    seen.add(key);
  }
  return route;
}

async function readBoundedResponse(response) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    const bytes = Buffer.from(chunk);
    total += bytes.length;
    if (total > MAX_RESPONSE_BYTES) throw new Error('Upstream response exceeds sixteen MiB');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function isApprovedPreflight(request, method = 'POST') {
  const requestedMethod = firstHeader(request.headers['access-control-request-method']);
  if (requestedMethod && requestedMethod.toUpperCase() !== method) return false;
  const requestedHeaders = firstHeader(request.headers['access-control-request-headers']);
  if (!requestedHeaders) return true;
  return requestedHeaders
    .split(',')
    .map((header) => header.trim().toLowerCase())
    .every((header) => APPROVED_PREFLIGHT_HEADERS.has(header));
}

function hasValidCanaryToken(request, expectedToken) {
  const suppliedToken = firstHeader(request.headers[CANARY_TOKEN_HEADER]) ?? '';
  const supplied = Buffer.from(suppliedToken, 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function validateUpstream(rawHost, allowLoopbackUpstreamForTest) {
  const upstream = new URL(rawHost ?? '');
  if (upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search) {
    throw new Error('PostHog canary upstream must be an origin without credentials or a path');
  }
  const testLoopback =
    allowLoopbackUpstreamForTest &&
    upstream.protocol === 'http:' &&
    (upstream.hostname === '127.0.0.1' || upstream.hostname === 'localhost');
  if (!APPROVED_UPSTREAM_ORIGINS.has(upstream.origin) && !testLoopback) {
    throw new Error(`Unapproved PostHog canary upstream origin: ${upstream.origin}`);
  }
  return upstream;
}

async function readBoundedBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_REQUEST_BYTES) throw new RequestTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function forwardRequestHeaders(input) {
  const output = {};
  for (const [key, value] of Object.entries(input)) {
    if (!REQUEST_HEADERS_TO_FORWARD.has(key) || value === undefined) continue;
    output[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  return output;
}

function forwardResponseHeaders(input) {
  const output = {};
  for (const [key, value] of input.entries()) {
    if (!RESPONSE_HEADERS_TO_DROP.has(key)) output[key] = value;
  }
  return output;
}

function firstHeader(value) {
  return Array.isArray(value) ? value[0] : value;
}

function appendVary(current, value) {
  if (!current) return value;
  const entries = current.split(',').map((entry) => entry.trim().toLowerCase());
  return entries.includes(value.toLowerCase()) ? current : `${current}, ${value}`;
}

function closeServer(server, sockets = new Set()) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    for (const socket of sockets) socket.destroy();
  });
}

class RequestTooLargeError extends Error {}
