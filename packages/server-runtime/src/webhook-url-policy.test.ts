import { describe, expect, it } from 'vitest';
import {
  checkResolvedAddress,
  checkWebhookUrl,
  isPrivateIp,
  parseAllowedInternalHosts,
} from './webhook-url-policy';

describe('webhook-url-policy', () => {
  const allowed = parseAllowedInternalHosts(' GoPaaS-App.internal , 172.18.0.5 ,');

  it('parse les hôtes autorisés', () => {
    expect(allowed).toEqual(['gopaas-app.internal', '172.18.0.5']);
    expect(parseAllowedInternalHosts(undefined)).toEqual([]);
    expect(parseAllowedInternalHosts('')).toEqual([]);
    expect(parseAllowedInternalHosts('a.internal.')).toEqual(['a.internal']);
  });

  it('contrôle statique', () => {
    expect(checkWebhookUrl('http://gopaas-app.internal/hook', allowed)).toEqual({ ok: true, internal: true });
    expect(checkWebhookUrl('http://GOPAAS-APP.internal./hook', allowed)).toEqual({ ok: true, internal: true });
    expect(checkWebhookUrl('https://172.18.0.5/hook', allowed)).toEqual({ ok: true, internal: true });
    expect(checkWebhookUrl('http://other.internal/hook', allowed)).toMatchObject({ ok: false, code: 'WEBHOOK_HTTPS_REQUIRED' });
    expect(checkWebhookUrl('https://10.0.0.8/hook', allowed)).toMatchObject({ ok: false, code: 'WEBHOOK_PRIVATE_IP' });
    expect(checkWebhookUrl('https://localhost/hook', [])).toMatchObject({ ok: false, code: 'WEBHOOK_PRIVATE_HOST' });
    expect(checkWebhookUrl('https://hook.local/hook', [])).toMatchObject({ ok: false, code: 'WEBHOOK_PRIVATE_HOST' });
    expect(checkWebhookUrl('not a url', [])).toMatchObject({ ok: false, code: 'INVALID_WEBHOOK_URL' });
    expect(checkWebhookUrl('https://example.com/hook', [])).toEqual({ ok: true, internal: false });
  });

  it('contrôle après résolution DNS', () => {
    expect(checkResolvedAddress('gopaas-app.internal', '172.18.0.9', allowed)).toEqual({ ok: true, internal: true });
    expect(checkResolvedAddress('gopaas-app.internal', '127.0.0.1', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', '::1', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', '0.0.0.0', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', '169.254.169.254', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', 'fe80::1', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', '::ffff:127.0.0.1', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', '::ffff:169.254.169.254', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
    expect(checkResolvedAddress('gopaas-app.internal', '::ffff:10.0.0.1', allowed)).toEqual({ ok: true, internal: true });
    expect(checkResolvedAddress('example.com', '::ffff:10.0.0.1', [])).toMatchObject({ code: 'WEBHOOK_PRIVATE_IP' });
    expect(checkResolvedAddress('example.com', '192.168.1.4', [])).toMatchObject({ code: 'WEBHOOK_PRIVATE_IP' });
    expect(checkResolvedAddress('other.internal', '10.0.0.4', allowed)).toMatchObject({ code: 'WEBHOOK_PRIVATE_IP' });
    expect(checkResolvedAddress('example.com', '93.184.216.34', [])).toEqual({ ok: true, internal: false });
  });

  it('interdit :: et 0.0.0.0/8', () => {
    for (const a of ['::', '0:0:0:0:0:0:0:0', '0.1.2.3', '::ffff:0.0.0.0']) {
      expect(checkResolvedAddress('gopaas-app.internal', a, allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
      expect(isPrivateIp(a)).toBe(true);
    }
  });

  it('isPrivateIp', () => {
    expect(isPrivateIp('10.1.2.3')).toBe(true);
    expect(isPrivateIp('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateIp('8.8.8.8')).toBe(false);
  });
});
