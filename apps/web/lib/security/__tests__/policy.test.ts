import { describe, expect, it } from 'vitest';
import { isUploadPath, loadSecurityConfig } from '../config';
import { evaluateRequest, type PolicyRequest } from '../policy';
import { createSessionToken, verifySessionToken } from '../session';

const NOW = 1_800_000_000_000;
const PASSWORD = 'correct horse battery';

function request(overrides: { method?: string; pathname?: string; headers?: Record<string, string>; sessionToken?: string } = {}): PolicyRequest {
  const headers = new Headers({ host: 'localhost:3000', ...overrides.headers });
  return { method: overrides.method ?? 'GET', pathname: overrides.pathname ?? '/', headers, sessionToken: overrides.sessionToken };
}

const jsonPost = (headers: Record<string, string> = {}) =>
  request({ method: 'POST', pathname: '/api/chat', headers: { 'content-type': 'application/json', 'content-length': '20', ...headers } });

describe('request policy — default (this computer only)', () => {
  const config = loadSecurityConfig({});

  it('allows the app’s own pages and same-origin API calls with no login', async () => {
    expect(await evaluateRequest(request(), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(jsonPost({ origin: 'http://localhost:3000', 'sec-fetch-site': 'same-origin' }), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(request({ headers: { host: '127.0.0.1:3000' } }), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(request({ headers: { host: '[::1]:3000' } }), config, NOW)).toEqual({ action: 'allow' });
  });

  it('allows a local non-browser client (no Origin, no Sec-Fetch-Site)', async () => {
    expect(await evaluateRequest(jsonPost(), config, NOW)).toEqual({ action: 'allow' });
  });

  // DNS rebinding: evil.example resolves to 127.0.0.1, so the browser calls
  // us "same-origin" — but the Host header still names the attacker's domain.
  it('rejects DNS rebinding: any Host that is not this machine, for reads and writes', async () => {
    for (const host of ['evil.example:3000', 'evil.example', '192.168.1.20:3000', 'localhost.evil.example', '127.0.0.1.nip.io:3000']) {
      const read = await evaluateRequest(request({ pathname: '/api/conversations', headers: { host } }), config, NOW);
      expect(read, host).toMatchObject({ action: 'deny', status: 403 });
      const write = await evaluateRequest(jsonPost({ host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }), config, NOW);
      expect(write, host).toMatchObject({ action: 'deny', status: 403 });
    }
    expect(await evaluateRequest(request({ headers: { host: '' } }), config, NOW)).toMatchObject({ action: 'deny', status: 400 });
  });

  it('rejects cross-site write requests (CSRF) by Origin and by Sec-Fetch-Site', async () => {
    for (const headers of [
      { origin: 'https://evil.example' },
      { origin: 'http://localhost:4000' }, // another local app on a different port is a different origin
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ]) {
      expect(await evaluateRequest(jsonPost(headers), config, NOW), JSON.stringify(headers)).toMatchObject({ action: 'deny', status: 403 });
    }
    // A bodiless cross-site DELETE is blocked the same way.
    const del = request({ method: 'DELETE', pathname: '/api/conversations/abc', headers: { origin: 'https://evil.example' } });
    expect(await evaluateRequest(del, config, NOW)).toMatchObject({ action: 'deny', status: 403 });
  });

  // The classic CSRF bypass: a hidden HTML form or a "simple" fetch can send
  // text/plain or form-encoded bodies cross-site without a CORS preflight.
  it('rejects write bodies that are not application/json', async () => {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx', '']) {
      const req = request({ method: 'POST', pathname: '/api/chat', headers: { 'content-type': contentType, 'content-length': '10' } });
      expect(await evaluateRequest(req, config, NOW), contentType).toMatchObject({ action: 'deny', status: 415 });
    }
    const chunked = request({ method: 'POST', pathname: '/api/chat', headers: { 'transfer-encoding': 'chunked', 'content-type': 'text/plain' } });
    expect(await evaluateRequest(chunked, config, NOW)).toMatchObject({ action: 'deny', status: 415 });
    expect(await evaluateRequest(jsonPost({ 'content-type': 'application/json; charset=utf-8' }), config, NOW)).toEqual({ action: 'allow' });
  });

  it('rejects oversized bodies and honours CORTEXCHAT_MAX_BODY_BYTES', async () => {
    expect(await evaluateRequest(jsonPost({ 'content-length': String(1024 * 1024 + 1) }), config, NOW)).toMatchObject({ action: 'deny', status: 413 });
    const small = loadSecurityConfig({ CORTEXCHAT_MAX_BODY_BYTES: '100' });
    expect(await evaluateRequest(jsonPost({ 'content-length': '101' }), small, NOW)).toMatchObject({ action: 'deny', status: 413 });
    expect(await evaluateRequest(jsonPost({ 'content-length': '100' }), small, NOW)).toEqual({ action: 'allow' });
  });

  it('blocks cross-site reads of the API but not top-level navigation to the app', async () => {
    const api = request({ pathname: '/api/memory', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(await evaluateRequest(api, config, NOW)).toMatchObject({ action: 'deny', status: 403 });
    const page = request({ pathname: '/', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(await evaluateRequest(page, config, NOW)).toEqual({ action: 'allow' });
  });
});

describe('request policy — network mode', () => {
  const env = { CORTEXCHAT_NETWORK_ACCESS: 'true', CORTEXCHAT_ACCESS_PASSWORD: PASSWORD, SESSION_SECRET: 's3cret' };
  const config = loadSecurityConfig(env);

  it('refuses everything when network access is on without a strong password', async () => {
    for (const bad of [{ CORTEXCHAT_NETWORK_ACCESS: '1' }, { CORTEXCHAT_NETWORK_ACCESS: '1', CORTEXCHAT_ACCESS_PASSWORD: 'short' }]) {
      const broken = loadSecurityConfig(bad);
      expect(broken.misconfiguration).toBeTruthy();
      expect(await evaluateRequest(request(), broken, NOW)).toMatchObject({ action: 'deny', status: 503 });
      expect(await evaluateRequest(request({ pathname: '/api/auth/login', method: 'POST' }), broken, NOW)).toMatchObject({ action: 'deny', status: 503 });
    }
  });

  it('requires a session for pages (redirect to login) and for the API (401) — including requests that claim to be local', async () => {
    expect(await evaluateRequest(request({ headers: { host: '192.168.1.20:3000' } }), config, NOW)).toEqual({ action: 'login' });
    expect(await evaluateRequest(request({ pathname: '/api/conversations', headers: { host: '192.168.1.20:3000' } }), config, NOW)).toMatchObject({ action: 'deny', status: 401 });
    // An unauthorized write from another device.
    expect(await evaluateRequest(jsonPost({ host: '192.168.1.20:3000' }), config, NOW)).toMatchObject({ action: 'deny', status: 401 });
    // "Host: localhost" proves nothing in network mode.
    expect(await evaluateRequest(request({ pathname: '/api/conversations' }), config, NOW)).toMatchObject({ action: 'deny', status: 401 });
  });

  it('leaves only the login flow reachable without a session', async () => {
    for (const pathname of ['/login', '/api/auth/login', '/manifest.webmanifest', '/icon-192.png']) {
      expect(await evaluateRequest(request({ pathname, headers: { host: 'pc.tailnet.ts.net' } }), config, NOW), pathname).toEqual({ action: 'allow' });
    }
    expect(await evaluateRequest(request({ pathname: '/api/health', headers: { host: 'pc.tailnet.ts.net' } }), config, NOW)).toMatchObject({ status: 401 });
  });

  it('accepts a valid session and rejects expired, forged and foreign ones', async () => {
    const good = await createSessionToken(config.sessionSecret, NOW + 60_000);
    const authed = (sessionToken: string) => request({ pathname: '/api/conversations', headers: { host: '192.168.1.20:3000' }, sessionToken });

    expect(await evaluateRequest(authed(good), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(authed(good), config, NOW + 120_000)).toMatchObject({ status: 401 }); // expired
    expect(await evaluateRequest(authed(`${NOW + 999_999_999}.${good.split('.')[1]}`), config, NOW)).toMatchObject({ status: 401 }); // expiry tampered
    expect(await evaluateRequest(authed('garbage'), config, NOW)).toMatchObject({ status: 401 });

    // Changing the password or SESSION_SECRET invalidates existing sessions.
    const otherPassword = loadSecurityConfig({ ...env, CORTEXCHAT_ACCESS_PASSWORD: 'a different long password' });
    expect(await evaluateRequest(authed(good), otherPassword, NOW)).toMatchObject({ status: 401 });
    const otherSecret = loadSecurityConfig({ ...env, SESSION_SECRET: 'rotated' });
    expect(await evaluateRequest(authed(good), otherSecret, NOW)).toMatchObject({ status: 401 });
  });

  it('still applies CSRF checks to signed-in requests', async () => {
    const token = await createSessionToken(config.sessionSecret, NOW + 60_000);
    const forged = { ...jsonPost({ host: '192.168.1.20:3000', origin: 'https://evil.example' }), sessionToken: token };
    expect(await evaluateRequest(forged, config, NOW)).toMatchObject({ action: 'deny', status: 403 });
  });

  it('restricts Host to CORTEXCHAT_ALLOWED_HOSTS when it is set', async () => {
    const restricted = loadSecurityConfig({ ...env, CORTEXCHAT_ALLOWED_HOSTS: 'pc.tailnet.ts.net, 192.168.1.20:3000' });
    const token = await createSessionToken(restricted.sessionSecret, NOW + 60_000);
    const at = (host: string) => request({ headers: { host }, sessionToken: token });
    expect(await evaluateRequest(at('pc.tailnet.ts.net'), restricted, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(at('192.168.1.20:3000'), restricted, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(at('localhost:3000'), restricted, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(at('evil.example'), restricted, NOW)).toMatchObject({ action: 'deny', status: 403 });
  });
});

describe('session tokens', () => {
  it('round-trip, and are bound to the secret and the expiry', async () => {
    const token = await createSessionToken('k', NOW + 1000);
    expect(await verifySessionToken('k', token, NOW)).toBe(true);
    expect(await verifySessionToken('other', token, NOW)).toBe(false);
    expect(await verifySessionToken('k', token, NOW + 1000)).toBe(false);
    expect(await verifySessionToken('k', undefined, NOW)).toBe(false);
    expect(await verifySessionToken('k', '.abc', NOW)).toBe(false);
    expect(await verifySessionToken('k', `${NOW + 1000}.!!!not-base64!!!`, NOW)).toBe(false);
  });
});

describe('request policy — file uploads', () => {
  const config = loadSecurityConfig({ CORTEXCHAT_MAX_BODY_BYTES: '1000', CORTEXCHAT_MAX_UPLOAD_BYTES: '5000' });
  const upload = (pathname: string, headers: Record<string, string> = {}, method = 'POST') =>
    request({ method, pathname, headers: { 'content-type': 'application/octet-stream', 'content-length': '2000', ...headers } });

  it('recognises only the two upload paths', () => {
    expect(isUploadPath('/api/documents')).toBe(true);
    expect(isUploadPath('/api/documents/0b6c1c2e-1111-4222-8333-444455556666/replace')).toBe(true);
    for (const path of [
      '/api/documents/',
      '/api/documents/abc',
      '/api/documents/abc/file',
      '/api/documents/abc/replace/',
      '/api/documents/abc/replace/more',
      '/api/documents/a/b/replace',
      '/api/documents/../chat/replace',
      '/api/documents/search',
      '/api/documentsx',
      '/api/chat',
      '/api/artifacts',
      '/API/documents',
    ]) {
      expect(isUploadPath(path), path).toBe(false);
    }
  });

  it('accepts raw bytes on the upload paths, up to the upload limit', async () => {
    expect(await evaluateRequest(upload('/api/documents'), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(upload('/api/documents/abc-123/replace'), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(upload('/api/documents', { 'content-type': 'application/octet-stream; x=1' }), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(upload('/api/documents', { 'content-length': '5000' }), config, NOW)).toEqual({ action: 'allow' });
    expect(await evaluateRequest(upload('/api/documents', { 'content-length': '5001' }), config, NOW)).toMatchObject({ action: 'deny', status: 413 });
  });

  it('refuses raw bytes everywhere else, and for other methods on the upload paths', async () => {
    for (const path of ['/api/chat', '/api/artifacts', '/api/documents/abc', '/api/documents/abc/actions', '/api/documents/search', '/api/collections']) {
      expect(await evaluateRequest(upload(path, { 'content-length': '10' }), config, NOW), path).toMatchObject({ action: 'deny', status: 415 });
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(await evaluateRequest(upload('/api/documents', { 'content-length': '10' }, method), config, NOW), method).toMatchObject({ action: 'deny', status: 415 });
    }
  });

  it('an upload path takes nothing but raw bytes, and the larger limit applies only there', async () => {
    for (const type of ['application/json', 'multipart/form-data; boundary=x', 'text/plain', 'application/x-www-form-urlencoded', 'application/octet-streamx', '']) {
      expect(await evaluateRequest(upload('/api/documents', { 'content-type': type }), config, NOW), type).toMatchObject({ action: 'deny', status: 415 });
    }
    // JSON elsewhere keeps the small limit.
    const json = request({ method: 'POST', pathname: '/api/chat', headers: { 'content-type': 'application/json', 'content-length': '2000' } });
    expect(await evaluateRequest(json, config, NOW)).toMatchObject({ action: 'deny', status: 413 });
  });

  it('an upload is still subject to the cross-site and Host checks', async () => {
    expect(await evaluateRequest(upload('/api/documents', { origin: 'https://evil.example' }), config, NOW)).toMatchObject({ action: 'deny', status: 403 });
    expect(await evaluateRequest(upload('/api/documents', { 'sec-fetch-site': 'cross-site' }), config, NOW)).toMatchObject({ action: 'deny', status: 403 });
    expect(await evaluateRequest(upload('/api/documents', { host: 'evil.example' }), config, NOW)).toMatchObject({ action: 'deny', status: 403 });
  });

  it('the upload limit defaults to 50 MB and ignores nonsense values', () => {
    expect(loadSecurityConfig({}).maxUploadBytes).toBe(50 * 1024 * 1024);
    expect(loadSecurityConfig({ CORTEXCHAT_MAX_UPLOAD_BYTES: 'lots' }).maxUploadBytes).toBe(50 * 1024 * 1024);
    expect(loadSecurityConfig({ CORTEXCHAT_MAX_UPLOAD_BYTES: '-5' }).maxUploadBytes).toBe(50 * 1024 * 1024);
  });
});
