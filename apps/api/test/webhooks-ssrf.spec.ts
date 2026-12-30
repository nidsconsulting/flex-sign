import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { WebhooksService } from '../src/webhooks/webhooks.service';

function service() {
  return new WebhooksService(null as never);
}

describe('WebhooksService anti-SSRF', () => {
  const svc = service();

  it('rejects non-https URLs', () => {
    expect(() => svc.assertSafeWebhookUrl('http://example.com/hook')).toThrow(
      BadRequestException,
    );
  });

  it('rejects localhost and .local hosts', () => {
    expect(() => svc.assertSafeWebhookUrl('https://localhost/hook')).toThrow(
      BadRequestException,
    );
    expect(() => svc.assertSafeWebhookUrl('https://hook.local/hook')).toThrow(
      BadRequestException,
    );
  });

  it('rejects cloud metadata IP', () => {
    expect(() =>
      svc.assertSafeWebhookUrl('https://169.254.169.254/latest/meta-data'),
    ).toThrow(BadRequestException);
  });

  it('rejects RFC1918 private IPs', () => {
    for (const ip of ['10.0.0.1', '192.168.1.1', '172.16.5.5', '127.0.0.1']) {
      expect(() => svc.assertSafeWebhookUrl(`https://${ip}/hook`)).toThrow(
        BadRequestException,
      );
    }
  });

  it('accepts public https URL', () => {
    expect(() =>
      svc.assertSafeWebhookUrl('https://hooks.example.com/gopaas-sign'),
    ).not.toThrow();
  });

  it('accepts an explicitly allowed internal host over http, still blocks others', () => {
    const previous = process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS;
    process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS = 'gopaas-app.internal';
    try {
      const svc2 = service();
      expect(() =>
        svc2.assertSafeWebhookUrl('http://gopaas-app.internal/hook'),
      ).not.toThrow();
      expect(() =>
        svc2.assertSafeWebhookUrl('http://other.internal/hook'),
      ).toThrow(BadRequestException);
    } finally {
      if (previous === undefined) delete process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS;
      else process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS = previous;
    }
  });
});
