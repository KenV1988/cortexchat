import { describe, expect, it } from 'vitest';
import { checkResolvedAddress, checkUrl, classifyAddress, normalizeUrl, parseAllowedPrivateHosts } from '../urlPolicy.js';

describe('classifyAddress', () => {
  const cases: Array<[string, string]> = [
    ['127.0.0.1', 'loopback'], ['127.255.255.254', 'loopback'], ['10.0.0.1', 'private'], ['172.16.0.1', 'private'], ['172.31.255.255', 'private'],
    ['172.32.0.1', 'public'], ['192.168.1.1', 'private'], ['169.254.169.254', 'link_local'], ['169.254.1.1', 'link_local'], ['100.64.0.1', 'cgnat'],
    ['100.127.255.255', 'cgnat'], ['100.128.0.1', 'public'], ['0.0.0.0', 'unspecified'], ['255.255.255.255', 'broadcast'], ['224.0.0.1', 'multicast'],
    ['240.0.0.1', 'reserved'], ['192.0.2.1', 'reserved'], ['198.51.100.1', 'reserved'], ['203.0.113.1', 'reserved'], ['198.18.0.1', 'reserved'],
    ['8.8.8.8', 'public'], ['93.184.216.34', 'public'],
    ['::1', 'loopback'], ['::', 'unspecified'], ['fe80::1', 'link_local'], ['fc00::1', 'unique_local'], ['fd12:3456::1', 'unique_local'], ['ff02::1', 'multicast'],
    ['2001:db8::1', 'reserved'], ['::ffff:127.0.0.1', 'loopback'], ['::ffff:7f00:1', 'loopback'], ['::ffff:10.0.0.1', 'private'], ['::ffff:8.8.8.8', 'public'],
    ['64:ff9b::7f00:1', 'loopback'], ['64:ff9b::a9fe:a9fe', 'link_local'], ['2002:7f00:1::', 'loopback'], ['2002:c0a8:101::1', 'private'], ['2002:808:808::1', 'public'],
    ['::127.0.0.1', 'loopback'], ['[::1]', 'loopback'], ['2606:4700:4700::1111', 'public'], ['fec0::1', 'private'], ['2001:0:1::1', 'reserved'],
    ['not-an-ip', 'invalid'], ['1.2.3', 'invalid'], ['::g', 'invalid'],
  ];
  it.each(cases)('%s is %s', (ip, cls) => expect(classifyAddress(ip)).toBe(cls));
});

describe('checkUrl', () => {
  const refused = (url: string, code: string) => {
    const r = checkUrl(url);
    expect(r.ok, url).toBe(false);
    if (!r.ok) expect(r.code).toBe(code);
  };
  it('accepts ordinary public addresses', () => {
    const r = checkUrl('https://example.com/a?b=1#frag');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url.hash).toBe('');
      expect(r.port).toBe(443);
    }
  });
  it('refuses other protocols', () => {
    for (const u of ['file:///etc/passwd', 'ftp://example.com/x', 'gopher://example.com/', 'data:text/html,hi', 'javascript:alert(1)', 'ws://example.com', 'view-source:http://example.com', 'chrome://settings']) refused(u, 'unsupported_protocol');
  });
  it('refuses credentials, garbage and empty hosts', () => {
    refused('http://user:pass@example.com/', 'credentials_in_url');
    refused('http://user@example.com/', 'credentials_in_url');
    refused('not a url', 'invalid_url');
    refused('http://', 'invalid_url');
  });
  it('refuses address literals in every spelling', () => {
    for (const u of [
      'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://0x7f000001/', 'http://0/', 'http://[::1]/',
      'http://[::ffff:127.0.0.1]/', 'http://10.1.2.3/', 'http://192.168.0.10:8080/', 'http://169.254.169.254/latest/meta-data/', 'http://[fe80::1]/', 'http://[fd00::1]/',
      'http://100.64.1.1/', 'http://[64:ff9b::7f00:1]/', 'http://[2002:7f00:1::]/', 'http://0.0.0.0:3000/', 'http://255.255.255.255/', 'http://224.0.0.1/',
    ]) refused(u, 'blocked_address');
  });
  it('refuses names that mean this machine or network', () => {
    for (const u of ['http://localhost/', 'http://LOCALHOST:3000/', 'http://app.localhost/', 'http://printer.local/', 'http://db.internal/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://localhost./', 'http://nas.lan/']) refused(u, 'blocked_hostname');
  });
  it('lifts the refusal only for an exact host:port on the allow-list', () => {
    const policy = { allowedPrivateHosts: ['127.0.0.1:8080', 'wiki.internal:443'], selfPorts: [3000] };
    expect(checkUrl('http://127.0.0.1:8080/x', policy).ok).toBe(true);
    expect(checkUrl('https://wiki.internal/page', policy).ok).toBe(true);
    expect(checkUrl('http://127.0.0.1:8081/x', policy).ok).toBe(false);
    expect(checkUrl('http://127.0.0.2:8080/x', policy).ok).toBe(false);
    expect(checkUrl('http://wiki.internal/page', policy).ok).toBe(false); // port 80, not 443
    expect(checkUrl('http://10.0.0.1:8080/', policy).ok).toBe(false);
  });
  it('never allows the application\'s own port, even when listed', () => {
    const policy = { allowedPrivateHosts: ['127.0.0.1:3000', 'localhost:3000'], selfPorts: [3000] };
    for (const u of ['http://127.0.0.1:3000/api/memory', 'http://localhost:3000/api/settings', 'http://[::1]:3000/']) {
      const r = checkUrl(u, policy);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('self_port');
    }
    // The same port on a public host is someone else's server.
    expect(checkUrl('http://example.com:3000/', policy).ok).toBe(true);
  });
});

describe('checkResolvedAddress', () => {
  const policy = { allowedPrivateHosts: [], selfPorts: [3000] };
  it('checks what a name resolved to', () => {
    expect(checkResolvedAddress('93.184.216.34', 443, false, policy).ok).toBe(true);
    expect(checkResolvedAddress('127.0.0.1', 80, false, policy).ok).toBe(false);
    expect(checkResolvedAddress('::ffff:10.0.0.5', 80, false, policy).ok).toBe(false);
    expect(checkResolvedAddress('10.0.0.5', 8080, true, policy).ok).toBe(true);
    const self = checkResolvedAddress('127.0.0.1', 3000, true, policy);
    expect(self.ok).toBe(false);
    if (!self.ok) expect(self.code).toBe('self_port');
    expect(checkResolvedAddress('garbage', 80, true, policy).ok).toBe(false);
  });
});

describe('helpers', () => {
  it('normalizes addresses for de-duplication', () => {
    expect(normalizeUrl('HTTPS://Example.com:443/a?utm_source=x&b=2&a=1&fbclid=z#top')).toBe('https://example.com/a?a=1&b=2');
    expect(normalizeUrl('http://example.com/?gclid=1')).toBe('http://example.com/');
  });
  it('parses the allow-list strictly', () => {
    expect(parseAllowedPrivateHosts(' 127.0.0.1:8080, wiki.internal:443 ,bad, http://x:1, *.corp:80, host:99999, [::1]:9000 ')).toEqual(['127.0.0.1:8080', 'wiki.internal:443', '[::1]:9000']);
    expect(parseAllowedPrivateHosts(undefined)).toEqual([]);
  });
});
